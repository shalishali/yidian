import { Injectable, Module } from '@nestjs/common';
import { InjectRepository, TypeOrmModule } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { OperationLog } from '../database/entities';

/** 全局操作日志（自动发货/消息/订单执行/商品/卡卷/系统） */
@Injectable()
export class LogService {
  constructor(@InjectRepository(OperationLog) private repo: Repository<OperationLog>) {}

  async add(module: string, action: string, ok = 1, detail = '', adminId = 0) {
    const row = this.repo.create({ module, action, ok: ok ? 1 : 0, detail, adminId });
    await this.repo.save(row);
    return row;
  }

  async list(q: any) {
    const page = Math.max(1, Number(q.page || 1));
    const limit = Math.min(100, Number(q.limit || 10));
    const qb = this.repo.createQueryBuilder('l');
    if (q.module) qb.andWhere('l.module = :m', { m: q.module });
    if (q.ok !== undefined && q.ok !== '' && q.ok !== 'ALL') qb.andWhere('l.ok = :ok', { ok: Number(q.ok) });
    if (q.keyword) qb.andWhere('(l.action LIKE :kw OR l.detail LIKE :kw)', { kw: `%${q.keyword}%` });
    const [list, count] = await qb
      .orderBy('l.id', 'DESC').skip((page - 1) * limit).take(limit).getManyAndCount();
    return {
      list: list.map((l) => ({
        id: l.id, module: l.module, action: l.action, ok: l.ok, detail: l.detail,
        admin_id: l.adminId, created_at: l.createdAt,
      })),
      count,
    };
  }
}

@Module({ imports: [TypeOrmModule.forFeature([OperationLog])], providers: [LogService], exports: [LogService] })
export class LogModule {}
