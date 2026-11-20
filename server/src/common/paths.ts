import * as path from 'path';

/**
 * 运行目录定位（M1 修复）：
 *   ts-node 运行：本文件位于 server/src/common → 上两级 = server/
 *   node dist 运行：本文件位于 server/dist/common → 上两级 = server/
 * 不再依赖 process.cwd()，任意目录启动都能找到 data/ 与 uploads/。
 */
export const SERVER_ROOT = path.join(__dirname, '..', '..');
/** 数据/上传目录可用环境变量覆盖：隔离测试实例（全新库+种子）不再污染生产库 */
export const DATA_DIR = process.env.YIDIAN_DATA_DIR
  ? path.resolve(process.env.YIDIAN_DATA_DIR)
  : path.join(SERVER_ROOT, 'data');
export const UPLOAD_DIR = process.env.YIDIAN_UPLOAD_DIR
  ? path.resolve(process.env.YIDIAN_UPLOAD_DIR)
  : path.join(SERVER_ROOT, 'uploads');
