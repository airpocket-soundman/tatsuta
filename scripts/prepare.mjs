import { chmodSync } from 'node:fs';
if(process.platform!=='win32')chmodSync(new URL('../bin/tatsuta-extension',import.meta.url),0o755);
