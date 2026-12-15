import {
  Controller, Get, Post, Query, Body, Param, HttpException, HttpStatus,
  Injectable, Module, Req, Res,
} from '@nestjs/common';
import { InjectRepository, TypeOrmModule } from '@nestjs/typeorm';
import { Repository, In, DataSource } from 'typeorm';
import { Raw } from 'typeorm';
import { CdkType, CdkCard, OperationLog, NotifyConfig, XyOrder } from '../database/entities';
import { LogService, LogModule } from './log.service';
import { PushService, PushModule } from './push.module';
import { withDbTransaction } from '../common/tx-lock';

@Injectable()
export class CdkService {
  constructor(
    private dataSource: DataSource,
    @InjectRepository(CdkType) private typeRepo: Repository<CdkType>,
    @InjectRepository(CdkCard) private cardRepo: Repository<CdkCard>,
    @InjectRepository(NotifyConfig) private notifyRepo: Repository<NotifyConfig>,
    private logs: LogService,
    private push: PushService,
  ) {}

  async types() {
    const types = await this.typeRepo.find({ order: { id: 'ASC' } });
    const out = [];
    for (const t of types) {
      const [total, unused] = await Promise.all([
        this.cardRepo.count({ where: { typeId: t.id } }),
        this.cardRepo.count({ where: { typeId: t.id, status: 0 } }),
      ]);
      out.push({
        id: t.id, name: t.name, start_name: t.startName,
        total, unused, used: total - unused - await this.cardRepo.count({ where: { typeId: t.id, status: 2 } }),
        voided: await this.cardRepo.count({ where: { typeId: t.id, status: 2 } }),
        stock_warn: t.stockWarn || 10,
        low_stock: unused <= (t.stockWarn || 10),
        created_at: t.createdAt,
      });
    }
    return out;
  }

  async saveType(body: any, adminId: number) {
    const name = String(body.name || '').trim();
    if (!name) throw new HttpException('类型名称不能为空', HttpStatus.BAD_REQUEST);
    if (body.id) {
      const t = await this.typeRepo.findOne({ where: { id: Number(body.id) } });
      if (!t) throw new HttpException('类型不存在', HttpStatus.BAD_REQUEST);
      t.name = name;
      t.startName = String(body.start_name || '');
      t.stockWarn = Number(body.stock_warn ?? 10);
      await this.typeRepo.save(t);
      await this.cardRepo.update({ typeId: t.id }, { typeName: name });
      await this.logs.add('卡卷', `编辑类型「${name}」`, 1, '', adminId);
      return t;
    }
    const t = this.typeRepo.create({ name, startName: String(body.start_name || ''), stockWarn: Number(body.stock_warn ?? 10) });
    await this.typeRepo.save(t);
    await this.logs.add('卡卷', `新建类型「${name}」`, 1, '', adminId);
    return t;
  }

  async deleteType(id: number, adminId: number) {
    const t = await this.typeRepo.findOne({ where: { id } });
    if (!t) throw new HttpException('类型不存在', HttpStatus.BAD_REQUEST);
    // M8 修复：类型下有任何卡密（含未用/作废）都拒绝删除，防库存误删
    const total = await this.cardRepo.count({ where: { typeId: id } });
    if (total > 0) {
      throw new HttpException(`该类型下仍有 ${total} 张卡密（含未用/作废），请先导出并作废清空后再删除`, HttpStatus.BAD_REQUEST);
    }
    await this.typeRepo.delete(id);
    await this.logs.add('卡卷', `删除类型「${t.name}」`, 1, '', adminId);
    return '删除成功';
  }

  async cards(q: any) {
    const page = Math.max(1, Number(q.page || 1));
    const limit = Math.min(200, Number(q.limit || 10));
    const where: any = {};
    if (q.type_id) where.typeId = Number(q.type_id);
    if (q.status !== undefined && q.status !== '' && q.status !== 'ALL') where.status = Number(q.status);
    if (q.keyword) where.cardNo = Raw((alias) => `${alias} LIKE :kw`, { kw: `%${q.keyword}%` });
    const [list, count] = await this.cardRepo.findAndCount({
      where, order: { id: 'DESC' }, skip: (page - 1) * limit, take: limit,
    });
    return {
      list: list.map((c) => ({
        id: c.id, type_id: c.typeId, type_name: c.typeName,
        card_no: c.cardNo, card_pwd: c.cardPwd, status: c.status,
        status_name: ['未使用', '已使用', '已作废'][c.status] || '未知',
        used_order_id: c.usedOrderId, used_at: c.usedAt, created_at: c.createdAt,
      })),
      count,
    };
  }

  /** 批量导入：一行一卡，格式 `卡号----密码` 或 `卡号,密码` 或仅卡号 */
  async import(body: any, adminId: number) {
    const typeId = Number(body.type_id);
    const t = await this.typeRepo.findOne({ where: { id: typeId } });
    if (!t) throw new HttpException('卡卷类型不存在', HttpStatus.BAD_REQUEST);
    const lines = String(body.text || '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
    if (!lines.length) throw new HttpException('导入内容为空', HttpStatus.BAD_REQUEST);

    const existing = new Set(
      (await this.cardRepo.find({ where: { typeId }, select: ['cardNo'] })).map((c) => c.cardNo),
    );
    let imported = 0, skipped = 0, crossType = 0;
    const toInsert: CdkCard[] = [];
    for (const line of lines) {
      let no = line, pwd = '';
      const sep = line.match(/----|\s+|,|，|\t/);
      if (sep) {
        no = line.slice(0, sep.index).trim();
        pwd = line.slice(sep.index + sep[0].length).trim();
      }
      if (!no || existing.has(no)) { skipped++; continue; }
      // 跨类型卡号查重（同卡号全局唯一，防重复入库）
      const dup = await this.cardRepo.findOne({ where: { cardNo: no }, select: ['id'] });
      if (dup) { skipped++; crossType++; existing.add(no); continue; }
      existing.add(no);
      toInsert.push(this.cardRepo.create({ typeId, typeName: t.name, cardNo: no, cardPwd: pwd, status: 0 }));
      imported++;
    }
    if (toInsert.length) await this.cardRepo.save(toInsert);
    await this.logs.add('卡卷', `导入卡密「${t.name}」`, 1, `成功 ${imported} 条，跳过 ${skipped} 条`, adminId);
    return { imported, skipped, cross_type: crossType };
  }

  async voidCard(id: number, adminId: number) {
    const upd = await this.cardRepo.createQueryBuilder()
      .update(CdkCard).set({ status: 2 })
      .where('id = :id AND status IN (0, 2)', { id }).execute();
    const c = await this.cardRepo.findOne({ where: { id } });
    if (!c) throw new HttpException('卡密不存在', HttpStatus.BAD_REQUEST);
    if (c.status === 1) throw new HttpException('已使用的卡密不可作废', HttpStatus.BAD_REQUEST);
    if (!upd.affected) return '已作废';
    await this.logs.add('卡卷', `作废卡密 ${c.cardNo}`, 1, `type=${c.typeName}`, adminId);
    return '已作废';
  }

  async voidBatch(ids: number[], adminId: number) {
    const unique = [...new Set((ids || []).map(Number).filter(Number.isInteger))];
    if (!unique.length) return { voided: 0 };
    const upd = await this.cardRepo.createQueryBuilder()
      .update(CdkCard).set({ status: 2 })
      .where('id IN (:...ids) AND status IN (0, 2)', { ids: unique }).execute();
    const n = upd.affected || 0;
    await this.logs.add('卡卷', `批量作废 ${n} 张`, 1, '', adminId);
    return { voided: n };
  }

  /** 导出 txt 流（带 BOM 的 CSV，Excel 直接打开） */
  async export(q: any, res: any) {
    const where: any = {};
    if (q.type_id) where.typeId = Number(q.type_id);
    if (q.status !== undefined && q.status !== '' && q.status !== 'ALL') where.status = Number(q.status);
    if (q.keyword) where.cardNo = Raw((alias) => `${alias} LIKE :kw`, { kw: `%${String(q.keyword)}%` });
    const list = await this.cardRepo.find({ where, order: { id: 'ASC' } });
    const esc = (v: any) => `"${String(v ?? '').replace(/"/g, '""')}"`; // CSV 引号转义，防逗号/引号破行
    const head = '卡号,密码,状态,使用订单,使用时间\n';
    const body = list.map((c) =>
      [c.cardNo, c.cardPwd, ['未使用', '已使用', '已作废'][c.status], c.usedOrderId || '', c.usedAt || ''].map(esc).join(',')
    ).join('\n');
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename=cdk_export_${Date.now()}.csv`);
    res.send('\uFEFF' + head + body);
  }

  /**
   * 引擎取卡（H2 修复：原子扣减）
   * 事务内挑选未用卡 + 条件 UPDATE（仅 status=0 才置已用）+ affected 校验，
   * 并发双请求不会拿到同一批卡；竞争失败整体回滚。
   */
  async takeCards(typeId: number, num: number, orderId: string, attemptId: string): Promise<{ ok: boolean; cards: CdkCard[]; remain: number }> {
    if (!attemptId) throw new Error('takeCards requires attemptId');
    let result: { ok: boolean; cards: CdkCard[]; remain: number };
    try {
      result = await withDbTransaction(() => this.dataSource.transaction(async (em) => {
        const unused = await em.find(CdkCard, { where: { typeId, status: 0 }, order: { id: 'ASC' }, take: num });
        if (unused.length < num) {
          return { ok: false, cards: [] as CdkCard[], remain: unused.length };
        }
        const ids = unused.map((c) => c.id);
        const upd = await em.createQueryBuilder()
          .update(CdkCard)
          .set({ status: 1, usedOrderId: orderId, usedAttemptId: attemptId, usedAt: new Date().toISOString() })
          .where('id IN (:...ids) AND status = 0', { ids })
          .execute();
        if ((upd.affected || 0) !== num) {
          throw new Error('CONCURRENT_TAKE'); // 卡已被并发请求抢走 → 回滚
        }
        const remain = await em.count(CdkCard, { where: { typeId, status: 0 } });
        return { ok: true, cards: unused, remain };
      }));
    } catch (e: any) {
      if (String(e?.message) === 'CONCURRENT_TAKE') {
        const remain = await this.cardRepo.count({ where: { typeId, status: 0 } });
        return { ok: false, cards: [], remain };
      }
      throw e;
    }
    if (!result.ok) return result;
    // 库存预警（事务外，失败不影响发货）
    const t = await this.typeRepo.findOne({ where: { id: typeId } });
    const threshold = t?.stockWarn || 10;
    if (result.remain <= threshold) {
      await this.logs.add('系统', `⚠ 卡卷库存预警：「${t?.name || typeId}」剩余 ${result.remain} 张`, 0);
      this.push.send('⚠️ 卡密库存预警', `「${t?.name || typeId}」仅剩 ${result.remain} 张（阈值 ${threshold}），请及时补充`).catch(() => {});
      const notify = await this.notifyRepo.findOne({ where: { id: 1 } });
      if (notify?.switches?.cdk_low) {
        await this.logs.add('系统', `已触发微信通知「卡卷不足」（模拟）`, 1);
      }
    }
    return result;
  }

  /**
   * 审查修复(P0-1 配套): 退卡——发货消息发送失败时，把该订单已取的卡退回库存。
   * 条件 UPDATE（仅 usedOrderId 匹配且 status=1 才回置 0），并发安全；
   * 返回退还张数。网盘通道无卡可退，调用方自行判断。
   */
  async returnCards(orderId: string, attemptId: string): Promise<number> {
    if (!attemptId) throw new Error('returnCards requires attemptId');
    const isGift = orderId.endsWith(':gift');
    const baseOrderId = isGift ? orderId.slice(0, -5) : orderId;
    const n = await withDbTransaction(() => this.dataSource.transaction(async (em) => {
      // 只有仍处于 sending 的当前 attempt 可退卡；成功落库或已切换 attempt 后不可追退。
      const order = await em.findOne(XyOrder, { where: { orderId: baseOrderId } });
      const active = isGift
        ? order?.giftState === 'sending' && order?.giftAttemptId === attemptId
        : order?.deliveryState === 'sending' && order?.deliveryAttemptId === attemptId;
      if (!active) return 0;
      const upd = await em.createQueryBuilder().update(CdkCard)
        .set({ status: 0, usedOrderId: '', usedAttemptId: null, usedAt: '' })
        .where('usedOrderId = :oid AND usedAttemptId = :aid AND status = 1', { oid: orderId, aid: attemptId })
        .execute();
      return upd.affected || 0;
    }));
    if (n) await this.logs.add('系统', `退卡 ${n} 张回库存（订单 ${orderId.slice(-6)} 发货失败回滚）`, 1);
    return n;
  }
}

@Controller()
export class CdkController {
  constructor(private svc: CdkService) {}

  @Get('card/card_type')
  types() { return this.svc.types(); }

  @Post('card/card_type/save')
  saveType(@Body() b: any, @Req() req: any) { return this.svc.saveType(b, req.adminId); }

  @Post('card/card_type/delete/:id')
  deleteType(@Param('id') id: string, @Req() req: any) { return this.svc.deleteType(Number(id), req.adminId); }

  @Get('home/Card_cdk/list')
  cards(@Query() q: any) { return this.svc.cards(q); }

  @Post('card/cdk/import')
  import(@Body() b: any, @Req() req: any) { return this.svc.import(b, req.adminId); }

  @Get('card/cdk/export')
  async export(@Query() q: any, @Res() res: any) { return this.svc.export(q, res); }

  @Post('card/cdk/void/:id')
  void(@Param('id') id: string, @Req() req: any) { return this.svc.voidCard(Number(id), req.adminId); }

  @Post('card/cdk/void_batch')
  voidBatch(@Body() b: any, @Req() req: any) { return this.svc.voidBatch(b?.ids || [], req.adminId); }
}

@Module({
  imports: [TypeOrmModule.forFeature([CdkType, CdkCard, NotifyConfig, OperationLog]), LogModule, PushModule],
  controllers: [CdkController],
  providers: [CdkService],
  exports: [CdkService],
})
export class CdkModule {}
