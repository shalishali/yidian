import { Module } from '@nestjs/common';
import { APP_GUARD, APP_INTERCEPTOR, APP_FILTER } from '@nestjs/core';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuthGuard } from './common/auth.guard';
import { TransformInterceptor } from './common/transform.interceptor';
import { HttpExceptionFilter } from './common/http-exception.filter';
import { DatabaseModule } from './database/database.module';
import { SeedModule } from './modules/seed.module';
import { AuthModule } from './modules/auth.module';
import { ProductModule } from './modules/product.module';
import { CdkModule } from './modules/cdk.module';
import { OrderModule } from './modules/order.module';
import { MessageModule } from './modules/message.module';
import { RateModule } from './modules/rate.module';
import { ConfigModule } from './modules/config.module';
import { ShopModule } from './modules/shop.module';
import { FileModule } from './modules/file.module';
import { StatisticModule } from './modules/statistic.module';
import { ConnectorModule } from './modules/connector.module';
import { EngineModule } from './modules/engine.module';
import { TasksModule } from './modules/tasks.module';
import { PanModule } from './modules/pan.module';
import { ComplianceModule } from './modules/compliance.module';
import { PipelineModule } from './modules/pipeline.module';
import { YdisksModule } from './modules/ydisks.module';
import { CollectModule } from './modules/collect.module';
import { PushModule } from './modules/push.module';

@Module({
  imports: [
    DatabaseModule,
    SeedModule,
    AuthModule,
    ProductModule,
    CdkModule,
    OrderModule,
    MessageModule,
    RateModule,
    ConfigModule,
    ShopModule,
    FileModule,
    StatisticModule,
    ConnectorModule,
    EngineModule,
    TasksModule,
    YdisksModule,
    CollectModule,
    PushModule,
    PanModule,
    ComplianceModule,
    PipelineModule,
  ],
  providers: [
    { provide: APP_GUARD, useClass: AuthGuard },
    { provide: APP_INTERCEPTOR, useClass: TransformInterceptor },
    { provide: APP_FILTER, useClass: HttpExceptionFilter },
  ],
})
export class AppModule {}
