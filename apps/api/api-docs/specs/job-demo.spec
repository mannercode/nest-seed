TEST "인증 없이 작업을 제출하면 401을 반환한다" \
    401 POST /job-demo/jobs \
    -H 'Content-Type: application/json' -d '{ "text": "Hello seed" }'

USER_ACCESS_TOKEN=$(create_and_login_user)

TEST "대문자 변환 작업을 제출하면 202와 작업 ID를 반환한다" \
    202 POST /job-demo/jobs \
    -H "Authorization: Bearer ${USER_ACCESS_TOKEN}" \
    -H 'Content-Type: application/json' -d '{ "text": "Hello seed" }'

JOB_ID=$(RESPONSE_FIELD jobId)

TEST "접수한 작업을 ID로 조회한다" \
    200 GET "/job-demo/jobs/${JOB_ID}" \
    -H "Authorization: Bearer ${USER_ACCESS_TOKEN}"

OTHER_USER_ACCESS_TOKEN=$(create_and_login_user)

TEST "다른 사용자의 작업을 조회하면 404를 반환한다" \
    404 GET "/job-demo/jobs/${JOB_ID}" \
    -H "Authorization: Bearer ${OTHER_USER_ACCESS_TOKEN}"
