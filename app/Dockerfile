# Zero runtime dependencies, so the image is just Node plus the source.
FROM node:22-alpine
ENV NODE_ENV=production \
    DATA_DIR=/data \
    # Trust the cluster CA so plain fetch() can talk to the Kubernetes API.
    NODE_EXTRA_CA_CERTS=/var/run/secrets/kubernetes.io/serviceaccount/ca.crt
WORKDIR /app
COPY package.json ./
COPY src ./src
RUN mkdir -p /data && chown node:node /data
USER node
EXPOSE 8080
CMD ["node", "src/index.js"]
