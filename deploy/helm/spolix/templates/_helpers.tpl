{{- define "app.name" -}}
{{- default .Chart.Name .Values.nameOverride | trunc 63 | trimSuffix "-" -}}
{{- end -}}

{{- define "app.fullname" -}}
{{- if .Values.fullnameOverride -}}
{{- .Values.fullnameOverride | trunc 63 | trimSuffix "-" -}}
{{- else -}}
{{- $name := default .Chart.Name .Values.nameOverride -}}
{{- if contains $name .Release.Name -}}
{{- .Release.Name | trunc 63 | trimSuffix "-" -}}
{{- else -}}
{{- printf "%s-%s" .Release.Name $name | trunc 63 | trimSuffix "-" -}}
{{- end -}}
{{- end -}}
{{- end -}}

{{- define "app.labels" -}}
app.kubernetes.io/name: {{ include "app.name" . }}
app.kubernetes.io/instance: {{ .Release.Name }}
app.kubernetes.io/version: {{ .Chart.AppVersion | quote }}
app.kubernetes.io/managed-by: {{ .Release.Service }}
{{- end -}}

{{- define "app.selectorLabels" -}}
app.kubernetes.io/name: {{ include "app.name" . }}
app.kubernetes.io/instance: {{ .Release.Name }}
{{- end -}}

{{/* Name of the secret holding DATABASE_URL (existing or generated). */}}
{{- define "app.dbSecretName" -}}
{{- if .Values.database.existingSecret -}}
{{- .Values.database.existingSecret -}}
{{- else -}}
{{- include "app.fullname" . }}-db
{{- end -}}
{{- end -}}

{{/* Name of the secret holding S3 credentials (existing or generated). */}}
{{- define "app.s3SecretName" -}}
{{- if .Values.storage.s3.existingSecret -}}
{{- .Values.storage.s3.existingSecret -}}
{{- else -}}
{{- include "app.fullname" . }}-secrets
{{- end -}}
{{- end -}}

{{/* Container environment shared by the deployment and backup CronJob. */}}
{{- define "app.env" -}}
- name: DATABASE_URL
  valueFrom:
    secretKeyRef:
      name: {{ include "app.dbSecretName" . }}
      key: {{ .Values.database.secretKey }}
- name: APP_URL
  value: {{ .Values.app.appUrl | quote }}
- name: TRUST_PROXY
  value: {{ .Values.app.trustProxy | quote }}
- name: LOG_LEVEL
  value: {{ .Values.app.logLevel | quote }}
- name: UPLOAD_DIR
  value: /data/uploads
- name: ATTACHMENT_MAX_MB
  value: {{ .Values.app.attachmentMaxMb | quote }}
- name: TRASH_RETENTION_DAYS
  value: {{ .Values.app.trashRetentionDays | quote }}
- name: STORAGE_DRIVER
  value: {{ .Values.storage.driver | quote }}
{{- if eq .Values.storage.driver "s3" }}
- name: S3_ENDPOINT
  value: {{ .Values.storage.s3.endpoint | quote }}
- name: S3_BUCKET
  value: {{ .Values.storage.s3.bucket | quote }}
- name: S3_REGION
  value: {{ .Values.storage.s3.region | quote }}
{{- if ne (toString .Values.storage.s3.forcePathStyle) "" }}
- name: S3_FORCE_PATH_STYLE
  value: {{ .Values.storage.s3.forcePathStyle | quote }}
{{- end }}
{{- if .Values.storage.s3.existingSecret }}
- name: S3_ACCESS_KEY_ID
  valueFrom:
    secretKeyRef:
      name: {{ .Values.storage.s3.existingSecret }}
      key: {{ .Values.storage.s3.accessKeyIdKey }}
- name: S3_SECRET_ACCESS_KEY
  valueFrom:
    secretKeyRef:
      name: {{ .Values.storage.s3.existingSecret }}
      key: {{ .Values.storage.s3.secretAccessKeyKey }}
{{- else if and .Values.storage.s3.accessKeyId .Values.storage.s3.secretAccessKey }}
- name: S3_ACCESS_KEY_ID
  valueFrom:
    secretKeyRef:
      name: {{ include "app.s3SecretName" . }}
      key: S3_ACCESS_KEY_ID
- name: S3_SECRET_ACCESS_KEY
  valueFrom:
    secretKeyRef:
      name: {{ include "app.s3SecretName" . }}
      key: S3_SECRET_ACCESS_KEY
{{- end }}
{{- end }}
{{- if .Values.smtp.host }}
- name: SMTP_HOST
  value: {{ .Values.smtp.host | quote }}
- name: SMTP_PORT
  value: {{ .Values.smtp.port | quote }}
- name: SMTP_SECURE
  value: {{ .Values.smtp.secure | quote }}
- name: SMTP_USER
  value: {{ .Values.smtp.user | quote }}
- name: SMTP_FROM
  value: {{ .Values.smtp.from | quote }}
{{- end }}
{{- if .Values.smtp.pass }}
- name: SMTP_PASS
  valueFrom:
    secretKeyRef:
      name: {{ include "app.fullname" . }}-secrets
      key: SMTP_PASS
{{- end }}
{{- if .Values.oidc.enabled }}
- name: OIDC_ISSUER
  value: {{ .Values.oidc.issuer | quote }}
- name: OIDC_CLIENT_ID
  value: {{ .Values.oidc.clientId | quote }}
- name: OIDC_SCOPES
  value: {{ .Values.oidc.scopes | quote }}
- name: OIDC_ALLOWED_DOMAINS
  value: {{ .Values.oidc.allowedDomains | quote }}
- name: OIDC_AUTO_PROVISION
  value: {{ .Values.oidc.autoProvision | quote }}
{{- if .Values.oidc.redirectUri }}
- name: OIDC_REDIRECT_URI
  value: {{ .Values.oidc.redirectUri | quote }}
{{- end }}
{{- if .Values.oidc.clientSecret }}
- name: OIDC_CLIENT_SECRET
  valueFrom:
    secretKeyRef:
      name: {{ include "app.fullname" . }}-secrets
      key: OIDC_CLIENT_SECRET
{{- end }}
{{- end }}
{{- if .Values.metrics.enabled }}
- name: METRICS_TOKEN
  valueFrom:
    secretKeyRef:
      name: {{ if .Values.metrics.existingSecret }}{{ .Values.metrics.existingSecret }}{{ else }}{{ include "app.fullname" . }}-secrets{{ end }}
      key: {{ .Values.metrics.secretKey }}
{{- end }}
{{- if .Values.ldap.enabled }}
- name: LDAP_URL
  value: {{ .Values.ldap.url | quote }}
- name: LDAP_BIND_DN
  value: {{ .Values.ldap.bindDn | quote }}
- name: LDAP_SEARCH_BASE
  value: {{ .Values.ldap.searchBase | quote }}
- name: LDAP_SEARCH_FILTER
  value: {{ .Values.ldap.searchFilter | quote }}
- name: LDAP_EMAIL_ATTRIBUTE
  value: {{ .Values.ldap.emailAttribute | quote }}
- name: LDAP_NAME_ATTRIBUTE
  value: {{ .Values.ldap.nameAttribute | quote }}
- name: LDAP_START_TLS
  value: {{ .Values.ldap.startTls | quote }}
- name: LDAP_TLS_REJECT_UNAUTHORIZED
  value: {{ .Values.ldap.tlsRejectUnauthorized | quote }}
- name: LDAP_TIMEOUT_MS
  value: {{ .Values.ldap.timeoutMs | quote }}
{{- if or .Values.ldap.bindPassword .Values.ldap.existingSecret }}
- name: LDAP_BIND_PASSWORD
  valueFrom:
    secretKeyRef:
      name: {{ if .Values.ldap.existingSecret }}{{ .Values.ldap.existingSecret }}{{ else }}{{ include "app.fullname" . }}-secrets{{ end }}
      key: {{ .Values.ldap.secretKey }}
{{- end }}
{{- end }}
{{- range $k, $v := .Values.extraEnv }}
- name: {{ $k }}
  value: {{ $v | quote }}
{{- end }}
{{- end -}}
