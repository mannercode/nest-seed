{{- define "nest-data.job" -}}
{{- $backup := eq .Values.mode "backup" -}}
{{- $storage := ne .Values.mode "verify" -}}
{{- $provider := and $storage (eq .Values.s3Credentials "provider") -}}
{{- $port := include "nest-data.port" . -}}
{{- $mongoImage := required "specify mongoImage" .Values.mongoImage -}}
{{- if .Values.deadlineSeconds }}
{{- if not (regexMatch "^[1-9][0-9]*$" (toString .Values.deadlineSeconds)) }}{{ fail "deadlineSeconds must be positive" }}{{ end }}
activeDeadlineSeconds: {{ .Values.deadlineSeconds }}
{{- end }}
backoffLimit: 0
template:
  spec:
    restartPolicy: Never
    automountServiceAccountToken: false
    {{- if $provider }}
    serviceAccountName: {{ required "specify serviceAccount with S3 access" .Values.serviceAccount | quote }}
    {{- end }}
    securityContext:
      runAsUser: 1000
      runAsGroup: 1000
      fsGroup: 1000
      fsGroupChangePolicy: OnRootMismatch
      runAsNonRoot: true
      seccompProfile: { type: RuntimeDefault }
    initContainers:
      - name: database
        image: {{ $mongoImage | quote }}
        restartPolicy: Always
        securityContext: &restricted
          allowPrivilegeEscalation: false
          capabilities: { drop: [ALL] }
        command: [mongod, --bind_ip, "127.0.0.1", --port, "{{ $port }}", --dbpath, /data/db, --logpath, /data/db/recovery.log, --logappend]
        startupProbe:
          exec: { command: [bash, -ec, "exec 3<>/dev/tcp/127.0.0.1/{{ $port }}"] }
        volumeMounts:
          - { name: recovery, mountPath: /data/db }
      - name: snapshot
        image: {{ $mongoImage | quote }}
        securityContext: *restricted
        env:
          {{- include "nest-data.snapshot-env" . | nindent 10 }}
        command: [bash, -eu, -c]
        args:
          - |
            umask 077
            # 도구의 오류에는 접속 문자열의 일부나 개별 문서가 포함될 수 있다.
            run_mongo_tool() {
              "$@" >/dev/null 2>&1 || {
                code=$?
                echo "$1 failed (exit $code)" >&2
                exit "$code"
              }
            }
            {{- if $backup }}
            mkdir "$BACKUP_DIR"
            run_mongo_tool mongodump --config=/access/mongo.yaml --oplog --archive="$BACKUP_DIR/mongo.archive.gz" --gzip
            {{- else }}
            test -s "$BACKUP_DIR/manifest.json"
            {{- end }}
            run_mongo_tool mongorestore --uri="$RECOVERY_MONGO_URI" --oplogReplay --objcheck --stopOnError --archive="$BACKUP_DIR/mongo.archive.gz" --gzip
        volumeMounts:
          - &archive { name: archive, mountPath: /backup, readOnly: {{ not $backup }} }
          {{- if $backup }}
          - { name: access, mountPath: /access, readOnly: true }
          {{- end }}
    containers:
      - name: photos
        image: {{ required "specify apiImage" .Values.apiImage | quote }}
        securityContext: *restricted
        command: [sh, -ec]
        args:
          - |
            MONGO_URI="$RECOVERY_MONGO_URI" node scripts/data/migrate.js verify
            exec node scripts/data/recovery.js {{ .Values.mode }}
        env:
          {{- include "nest-data.snapshot-env" . | nindent 10 }}
          {{- if $storage }}
          {{- $prefix := ternary "S3_" "RECOVERY_S3_" $backup }}
          - name: {{ $prefix }}CREDENTIALS
            value: {{ .Values.s3Credentials | quote }}
          {{- range $setting := list "ENDPOINT" "REGION" "FORCE_PATH_STYLE" "BUCKET" }}
          - name: {{ $prefix }}{{ $setting }}
            {{- if $backup }}
            valueFrom: { configMapKeyRef: { name: nest-api, key: S3_{{ $setting }} } }
            {{- else }}
            valueFrom: { secretKeyRef: { name: nest-recovery, key: S3_{{ $setting }} } }
            {{- end }}
          {{- end }}
          {{- if not $provider }}
          {{- range $key := list "ACCESS_KEY" "SECRET_KEY" }}
          - name: {{ $prefix }}{{ $key }}
            valueFrom: { secretKeyRef: { name: {{ ternary "nest-backup" "nest-recovery" $backup }}, key: S3_{{ $key }} } }
          {{- end }}
          {{- end }}
          {{- end }}
        volumeMounts: [*archive]
    volumes:
      - name: recovery
        emptyDir: {}
      - name: archive
        persistentVolumeClaim:
          claimName: {{ required "specify backupPvc" .Values.backupPvc | quote }}
          readOnly: {{ not $backup }}
      {{- if $backup }}
      - name: access
        secret:
          secretName: nest-backup
          defaultMode: 0440
          items: [{ key: mongo.yaml, path: mongo.yaml }]
      {{- end }}
{{- end }}

{{- define "nest-data.snapshot-env" -}}
- name: SNAPSHOT
  {{- if eq .Values.mode "backup" }}
  valueFrom: { fieldRef: { fieldPath: metadata.uid } }
  {{- else }}
  value: {{ .Values.snapshot | quote }}
  {{- end }}
- name: BACKUP_DIR
  value: "/backup/$(SNAPSHOT)"
- name: RECOVERY_MONGO_URI
  value: "mongodb://127.0.0.1:{{ include "nest-data.port" . }}"
- name: MONGO_DATABASE
  valueFrom: { configMapKeyRef: { name: nest-api, key: MONGO_DATABASE } }
{{- end }}

{{- define "nest-data.port" -}}27017{{- end }}
