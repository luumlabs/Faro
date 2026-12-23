import { authenticationAnswerIn } from './authentication.ts'
import { detectStoredSecret } from './memory.ts'
import { sensitiveCategory } from './sensitive.ts'

/** Whether a text may be said outside its conversation (a notice, a helper's brief, the day's agenda): no secret, no answer that signs in, nothing delicate. */
export const tellable = (text: string): boolean => !detectStoredSecret(text) && !sensitiveCategory(text) && !authenticationAnswerIn(text)
