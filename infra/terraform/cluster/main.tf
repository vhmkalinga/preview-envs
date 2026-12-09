data "aws_availability_zones" "available" {
  state = "available"
}

data "aws_ami" "ubuntu" {
  most_recent = true
  owners      = ["099720109477"] # Canonical
  filter {
    name   = "name"
    values = ["ubuntu/images/hvm-ssd-gp3/ubuntu-noble-24.04-amd64-server-*"]
  }
}

resource "aws_vpc" "this" {
  cidr_block           = "10.42.0.0/16"
  enable_dns_hostnames = true
  tags                 = { Name = var.name }
}

resource "aws_internet_gateway" "this" {
  vpc_id = aws_vpc.this.id
}

resource "aws_subnet" "public" {
  vpc_id                  = aws_vpc.this.id
  cidr_block              = "10.42.1.0/24"
  availability_zone       = data.aws_availability_zones.available.names[0]
  map_public_ip_on_launch = false # the node gets a stable Elastic IP instead
  tags                    = { Name = "${var.name}-public" }
}

resource "aws_route_table" "public" {
  vpc_id = aws_vpc.this.id
  route {
    cidr_block = "0.0.0.0/0"
    gateway_id = aws_internet_gateway.this.id
  }
}

resource "aws_route_table_association" "public" {
  subnet_id      = aws_subnet.public.id
  route_table_id = aws_route_table.public.id
}

resource "aws_security_group" "node" {
  name        = "${var.name}-node"
  description = "k3s node: public HTTP(S) for previews and webhooks, admin-only SSH and API"
  vpc_id      = aws_vpc.this.id

  ingress {
    description = "HTTP (previews, ACME HTTP-01)"
    from_port   = 80
    to_port     = 80
    protocol    = "tcp"
    cidr_blocks = ["0.0.0.0/0"]
  }
  ingress {
    description = "HTTPS (previews, GitHub webhooks)"
    from_port   = 443
    to_port     = 443
    protocol    = "tcp"
    cidr_blocks = ["0.0.0.0/0"]
  }
  ingress {
    description = "SSH"
    from_port   = 22
    to_port     = 22
    protocol    = "tcp"
    cidr_blocks = [var.admin_cidr]
  }
  ingress {
    description = "Kubernetes API"
    from_port   = 6443
    to_port     = 6443
    protocol    = "tcp"
    cidr_blocks = [var.admin_cidr]
  }
  egress {
    from_port   = 0
    to_port     = 0
    protocol    = "-1"
    cidr_blocks = ["0.0.0.0/0"]
  }
}

resource "aws_key_pair" "admin" {
  key_name   = "${var.name}-admin"
  public_key = var.ssh_public_key
}

# Allocated before the instance so its address can be baked into the API
# server certificate (--tls-san) and the nip.io preview domain.
resource "aws_eip" "node" {
  domain = "vpc"
  tags   = { Name = var.name }
}

resource "aws_instance" "node" {
  ami                    = data.aws_ami.ubuntu.id
  instance_type          = var.instance_type
  subnet_id              = aws_subnet.public.id
  vpc_security_group_ids = [aws_security_group.node.id]
  key_name               = aws_key_pair.admin.key_name

  root_block_device {
    volume_type = "gp3"
    volume_size = var.disk_gb
    encrypted   = true
  }

  metadata_options {
    http_tokens = "required" # IMDSv2 only
  }

  user_data = templatefile("${path.module}/cloud-init.yaml.tftpl", {
    public_ip   = aws_eip.node.public_ip
    k3s_version = var.k3s_version
  })
  user_data_replace_on_change = true

  tags = { Name = "${var.name}-k3s" }
}

resource "aws_eip_association" "node" {
  instance_id   = aws_instance.node.id
  allocation_id = aws_eip.node.id
}

locals {
  # Split the node price across CPU and memory using OpenCost's default
  # CPU:RAM cost ratio (1 core ≈ 7.46 GiB), so that a preview using the whole
  # node is charged exactly the node price. Previews are then billed for
  # their share of what the cluster really costs.
  cpu_to_gb_ratio = 0.031611 / 0.004237
  cpu_count       = data.aws_ec2_instance_type.node.default_vcpus
  memory_gb       = data.aws_ec2_instance_type.node.memory_size / 1024
  gb_hour_price   = var.node_hourly_price / (local.cpu_count * local.cpu_to_gb_ratio + local.memory_gb)
}

data "aws_ec2_instance_type" "node" {
  instance_type = var.instance_type
}
