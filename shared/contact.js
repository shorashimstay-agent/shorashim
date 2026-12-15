// The business's WhatsApp number, in one place: the website's contact links and the owner
// console's bot buttons (which open WhatsApp with an owner command typed in) both use it.
import { REMINDER_CALL_NUMBER } from './rules.js';

// The number itself lives in rules.js (REMINDER_CALL_NUMBER), which the backend also reads.
export const WHATSAPP_NUMBER = REMINDER_CALL_NUMBER;
