import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import * as fs from 'fs';
import { ALL_ENTITIES } from './entities';
import { DATA_DIR } from '../common/paths';

@Module({
  imports: [
    TypeOrmModule.forRoot({
      type: 'better-sqlite3',
      database: (() => {
        // M1 修复：__dirname 定位 data 目录，任意 cwd 启动一致
        fs.mkdirSync(DATA_DIR, { recursive: true });
        return `${DATA_DIR}/yidian.db`;
      })(),
      entities: ALL_ENTITIES,
      // 生产关闭自动改表(实体误改会直接打到真实库, SQLite 重建表有丢数据风险);
      // 结构变更走显式 SQL, 或临时 DB_SYNC=1 重启一次应用
      synchronize: process.env.DB_SYNC === '1',
    }),
  ],
  exports: [TypeOrmModule],
})
export class DatabaseModule {}
