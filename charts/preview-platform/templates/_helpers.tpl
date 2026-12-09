{{/* Must match slug() in app/src/format.js. */}}
{{- define "platform.slug" -}}
{{ . | lower | regexReplaceAll "[^a-z0-9-]+" "-" | trimPrefix "-" | trunc 30 | trimSuffix "-" }}
{{- end -}}
