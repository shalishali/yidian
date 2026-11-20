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
      synchronize: true, // 开发期自动同步表结构
    }),
  ],
  exports: [TypeOrmModule],
})
export class DatabaseModule {}
