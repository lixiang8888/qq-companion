// 她的 B 站专用浏览器目录：登录态活在这个目录里，删了就要重新扫码。
import { join } from 'node:path';

export function biliProfileDir(dataDir) {
  return join(dataDir, 'browser', 'bilibili-profile');
}
