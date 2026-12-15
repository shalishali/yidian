import { Module, OnApplicationBootstrap } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import * as fs from 'fs';
import { ALL_ENTITIES } from './entities';
import { DATA_DIR } from '../common/paths';
import { ensureDeliverySchema } from './schema';

// M1 修复：__dirname 定位 data 目录，任意 cwd 启动一致
fs.mkdirSync(DATA_DIR, { recursive: true });
const DB_FILE = `${DATA_DIR}/yidian.db`;

/** 全新库判定：文件不存在或 0 字节（首次安装） */
function isFreshDb(): boolean {
  try {
    return fs.statSync(DB_FILE).size === 0;
  } catch {
    return true;
  }
}

@Module({
  imports: [
    TypeOrmModule.forRoot({
      type: 'better-sqlite3',
      database: DB_FILE,
      entities: ALL_ENTITIES,
      // 生产默认关闭自动改表（实体误改会直接打到真实库，SQLite 重建表有丢数据风险）；
      // 结构变更走显式 SQL（server/sql/*.sql），或临时 DB_SYNC=1 重启一次应用。
      // 例外：全新库首次启动自动建表并写入种子数据，否则新克隆拉下来直接起不来。
      synchronize:
        process.env.DB_SYNC === '1' || (process.env.DB_SYNC !== '0' && isFreshDb()),
    }),
  ],
  exports: [TypeOrmModule],
})
export class DatabaseModule implements OnApplicationBootstrap {
  constructor(private dataSource: DataSource) {}

  async onApplicationBootstrap() {
    await ensureDeliverySchema(this.dataSource);
  }
}
