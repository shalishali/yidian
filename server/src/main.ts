import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import * as express from 'express';
import { AppModule } from './app.module';
import { UPLOAD_DIR } from './common/paths';

async function bootstrap() {
  const app = await NestFactory.create(AppModule);
  app.setGlobalPrefix('adminapi');
  // S6 修复：收紧 CORS 到本机开发来源（vite 5180 / 任意 localhost 端口）
  // 额外来源用环境变量 CORS_ORIGINS 配置（逗号分隔，如 http://1.2.3.4,https://x.com）——IP 不进源码
  const extraOrigins = (process.env.CORS_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean);
  app.enableCors({
    origin(origin, cb) {
      if (!origin || /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin) || extraOrigins.includes(origin)) return cb(null, true);
      cb(new Error('Not allowed by CORS'));
    },
    credentials: true,
  });
  // 素材静态目录（M1：__dirname 定位，不再依赖 cwd；H3：白名单外文件本就不可落盘）
  app.use('/uploads', express.static(UPLOAD_DIR, { maxAge: '7d' }));
  const host = String(process.env.HOST || '127.0.0.1').trim() || '127.0.0.1';
  const port = Number(process.env.PORT || 3001);
  await app.listen(port, host);
  const displayHost = host.includes(':') ? `[${host}]` : host;
  console.log(`[yidian] API 服务已启动: http://${displayHost}:${port}/adminapi（监听 ${host}:${port}）`);
  // 审查修复(P0): 不再打印默认口令到日志——seed 只在库为空时建默认号，且日志常被收集
}
bootstrap();
