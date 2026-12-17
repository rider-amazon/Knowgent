import {fileURLToPath} from 'node:url';
export const defaultDataRoot=(kind='learning')=>fileURLToPath(new URL(`../../.teacher-agent/${kind}/`,import.meta.url));
