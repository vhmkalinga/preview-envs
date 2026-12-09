{{- define "preview.labels" -}}
app.kubernetes.io/part-of: preview-env
app.kubernetes.io/managed-by: preview-controller
preview.platform/pr: {{ .Values.prNumber | quote }}
{{- end -}}

{{- define "preview.image" -}}
{{ .Values.image.repository }}:{{ .Values.image.tag | default .Values.headSha | required "image.tag or headSha is required" }}
{{- end -}}

{{- define "preview.seedSql" -}}
{{ .Values.seed.sql | default (.Files.Get "files/seed.sql") }}
{{- end -}}
