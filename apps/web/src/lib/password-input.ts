import { PASSWORD_LENGTH } from 'api/dtos'

export const passwordInput = {
    pattern: `[\\s\\S]{${PASSWORD_LENGTH.min},${PASSWORD_LENGTH.max}}`,
    title: `비밀번호는 공백을 포함해 ${PASSWORD_LENGTH.min}~${PASSWORD_LENGTH.max}자로 입력하세요.`
}
