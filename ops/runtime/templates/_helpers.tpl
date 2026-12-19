{{- define "nest.check" -}}
{{- if not (regexMatch "^[a-z0-9.-]+$" .Values.host) }}{{ fail "host must be a DNS name" }}{{ end }}
{{- if not (has .Values.phase (list "platform" "migration" "release")) }}{{ fail "Invalid phase" }}{{ end }}
{{- if ne .Values.phase "platform" }}
{{- if eq .Values.revision "inactive" }}{{ fail "Reserved revision" }}{{ end }}
{{- if not (regexMatch "^[a-z0-9][a-z0-9-]{0,30}[a-z0-9]$" .Values.revision) }}{{ fail "Invalid revision" }}{{ end }}
{{- range $key,$image := .Values.images }}
{{- if not (regexMatch "^[a-z0-9./_:-]+@sha256:[a-f0-9]{64}$" $image) }}{{ fail (printf "Pin %s by digest" $key) }}{{ end }}
{{- end }}
{{- end }}
{{- range $key,$value := merge (deepCopy .Values.api) .Values.storage }}
{{- if or (empty $value) (not (kindIs "string" $value)) }}{{ fail (printf "%s must be a nonempty string" $key) }}{{ end }}
{{- if regexMatch "SECRET|PASSWORD|TOKEN$|ACCESS_KEY|MONGO_URI" $key }}{{ fail "Store credentials in Secrets" }}{{ end }}
{{- end }}
{{- if not (has .Values.api.S3_CREDENTIALS (list "provider" "static")) }}{{ fail "Choose S3_CREDENTIALS" }}{{ end }}
{{- if not (hasPrefix "https://" .Values.storage.S3_ENDPOINT) }}{{ fail "S3 requires HTTPS" }}{{ end }}
{{- if or (ne .Values.api.REDIS_TLS "true") (ne .Values.api.NATS_TLS "true") }}{{ fail "Redis and NATS require TLS" }}{{ end }}
{{- range $k,$v := .Values.limits }}{{ if not (regexMatch "^[1-9][0-9]*$" (toString $v)) }}{{ fail (printf "Invalid %s" $k) }}{{ end }}{{ end }}
{{- end -}}

{{- define "nest.security" -}}
allowPrivilegeEscalation: false
capabilities: { drop: [ALL] }
runAsNonRoot: true
seccompProfile: { type: RuntimeDefault }
{{- end -}}

{{- define "nest.ca" -}}
{{- if .Values.privateCa }}
volumes:
  - name: ca
    configMap: {name: nest-ca}
{{- end }}
{{- end -}}
{{- define "nest.mount" -}}
{{- if .Values.privateCa }}
volumeMounts:
  - {name: ca, mountPath: /etc/nest-ca, readOnly: true}
{{- end }}
{{- end -}}
