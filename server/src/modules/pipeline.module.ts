import {
  Controller, Get, Post, Headers, Body, Res, Injectable, Module, OnModuleInit,
  HttpException, HttpStatus,
} from '@nestjs/common';
import { InjectRepository, TypeOrmModule } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import * as crypto from 'crypto';
import { Product, DeliveryConfig, BasicConfig, OperationLog } from '../database/entities';
import { LogService, LogModule } from './log.service';
import { Public } from '../common/index';
import { xyImageUrl } from './pan.module';

/**
 * 批量上架流水线回写 —— Part 2（整合方案 4.2）
 *
 * xy 发布成功后 webhook POST 到这里，按 item_id upsert 商品档案：
 *   product.goods_id = 闲鱼 item_id；delivery_config: diskType=1(网盘)、wp_txt=发货文案快照、
 *   pan_fid/share_url 元数据、executor='ydisks'（Mode A：Ydisks 规则发货，yidian 引擎不介入）
 */
// 旧版代码里硬编码过默认密钥 '5fd8...'（与已公开的 JWT 默认密钥同类问题）：
// 现在 secret 只有两个合法来源——环境变量，或首启随机生成落 DB；代码不再带任何默认值。
const ENV_SECRET = process.env.PIPELINE_WEBHOOK_SECRET || '';

@Injectable()
export class PipelineService implements OnModuleInit {
  private recent: any[] = [];

  constructor(
    @InjectRepository(Product) private productRepo: Repository<Product>,
    @InjectRepository(DeliveryConfig) private cfgRepo: Repository<DeliveryConfig>,
    @InjectRepository(BasicConfig) private basicRepo: Repository<BasicConfig>,
    @InjectRepository(OperationLog) private opRepo: Repository<OperationLog>,
    private logs: LogService,
  ) {}

  async onModuleInit() {
    // webhook secret 落 KV（与 xy shelf/config.json 的 webhook.secret 保持一致）
    let row = await this.basicRepo.findOne({ where: { key: 'pipeline_webhook_secret' } });
    if (!row) {
      const s = ENV_SECRET || crypto.randomBytes(32).toString('hex');
      row = await this.basicRepo.save(this.basicRepo.create({ key: 'pipeline_webhook_secret', value: JSON.stringify(s) }));
      // 随机生成时必须在日志里留痕提醒: xy 侧 config.json 要同步这个新密钥
      if (!ENV_SECRET) {
        await this.logs.add('流水线', 'webhook 密钥首启随机生成', 1, '部署后需同步到 xy config.json 的 webhook.secret');
      }
    } else if (ENV_SECRET) {
      // 环境变量显式指定时以环境变量为准(轮换入口)
      row.value = JSON.stringify(ENV_SECRET);
      await this.basicRepo.save(row);
    }
    // 启动时展示最近回写（从操作日志捞最近 20 条 pipeline 记录）
    const rows = await this.opRepo.find({
      where: { module: '流水线' },
      order: { id: 'DESC' },
      take: 20,
    });
    this.recent = rows.map((r) => ({ id: r.id, action: r.action, ok: r.ok, detail: r.detail, created_at: r.createdAt }));
  }

  private async secret(): Promise<string> {
    const row = await this.basicRepo.findOne({ where: { key: 'pipeline_webhook_secret' } });
    if (!row) return ENV_SECRET;   // 无行无环境变量 → 空密钥, 校验必失败(fail-closed)
    try {
      const v = JSON.parse(row.value);
      return String(v);
    } catch {
      return row.value;
    }
  }

  /**
   * webhook 入口（controller 用 @Res 直控 HTTP 状态码）：
   * 失败返回真实 401/400，让 xy 侧能感知（包络统一 HTTP 200 会造成失败静默）。
   */
  async callbackSafe(headers: Record<string, string>, body: any): Promise<{ httpStatus: number; payload: any }> {
    try {
      const data = await this.callback(headers, body);
      return { httpStatus: 200, payload: { status: 200, msg: 'success', data } };
    } catch (e: any) {
      const code = e instanceof HttpException ? e.getStatus() : 500;
      const msg = e instanceof HttpException ? String((e.getResponse() as any)?.message || e.message) : String(e?.message || '内部错误');
      return { httpStatus: code >= 400 && code < 600 ? code : 500, payload: { status: code, msg } };
    }
  }

  async callback(headers: Record<string, string>, body: any) {
    // secret 校验（header 或 body.secret 二选一）
    const expected = await this.secret();
    const got = headers['x-webhook-secret'] || body?.secret || '';
    const a = crypto.createHash('sha256').update(String(got)).digest();
    const b = crypto.createHash('sha256').update(expected).digest();
    if (!got || !crypto.timingSafeEqual(a, b)) {
      throw new HttpException('webhook secret 校验失败', HttpStatus.UNAUTHORIZED);
    }

    const itemId = String(body?.item_id || '');
    if (!itemId) throw new HttpException('缺少 item_id', HttpStatus.BAD_REQUEST);
    // restock 重发回写：旧商品自动下架（新 item_id 照常建档）
    const oldItemId = String(body?.old_item_id || '');
    let carrySource: string | null = null; // P0.4 补：重发布/重发新行的来源标记继承旧行（未标注会被 gate 拦）
    if (oldItemId && oldItemId !== itemId) {
      const oldP = await this.productRepo.findOne({ where: { goodsId: oldItemId } });
      if (oldP) {
        carrySource = oldP.sourceType || null;
        if (oldP.itemStatus === 1) {
          oldP.itemStatus = 0;
          oldP.isShow = 0;
          oldP.quan = 0; // 平台侧已被售罄下架(库存→0)；同步复活守卫靠 quan=0 识别
          await this.productRepo.save(oldP);
          await this.logs.add('流水线', `售罄重发：旧商品「${oldP.storeName}」已下架`, 1, `${oldItemId} → ${itemId}`);
        }
      }
    }
    const title = String(body?.title || body?.name || `流水线商品 ${itemId}`);
    const price = Number(body?.price || 0);
    const wpTxt = String(body?.delivery_text || '');
    // xy 回传的是本地图片路径 → 转成 yidian 图片代理 URL（http 开头的原样保留）
    const images: string[] = Array.isArray(body?.images) ? body.images.filter(Boolean) : [];
    const imgUrls = images.map((p) => (String(p).startsWith('http') ? String(p) : xyImageUrl(String(p))));

    // upsert 商品档案（店铺归属用占位账号 ydisks，列表展示"Ydisks 托管"）
    let product = await this.productRepo.findOne({ where: { goodsId: itemId } });
    if (!product) {
      product = this.productRepo.create({
        goodsId: itemId, nickId: 'ydisks', storeName: title, picUrl: imgUrls[0] || '',
      });
    }
    product.nickId = product.nickId || 'ydisks';
    product.storeName = title;
    product.price = price;
    // 商品简介(2026-12-06: xy webhook 回传 description, 详情页"商品简介"来源; 有值才覆盖)
    const desc = String(body?.description || '').trim();
    if (desc) product.storeInfo = desc.slice(0, 2000);
    if (imgUrls.length) {
      product.picUrl = imgUrls[0];
      product.sliderImage = imgUrls;
    }
    product.itemStatus = 1;
    product.isShow = 1;
    product.isVirtual = 1;
    // 发布回包带 quantity(重发布链)时直接落库存, 不用等 10h 商品同步补(否则新行显示「已售罄」)
    const quan = Number(body?.quantity);
    if (Number.isFinite(quan) && quan > 0) product.quan = Math.floor(quan);
    if (carrySource && !product.sourceType) product.sourceType = carrySource; // 来源标记随旧商品继承
    await this.productRepo.save(product);

    // upsert 发货配置（executor=ydisks：engine 跳过，Ydisks 规则发货）
    let cfg = await this.cfgRepo.findOne({ where: { goodsId: itemId } });
    if (!cfg) cfg = this.cfgRepo.create({ goodsId: itemId, nickId: product.nickId });
    cfg.diskType = 1; // 网盘通道
    if (wpTxt) cfg.wpTxt = wpTxt;
    cfg.panFid = String(body?.quark_fid || '') || cfg.panFid;
    cfg.shareUrl = String(body?.share_url || '') || cfg.shareUrl;
    cfg.executor = String(body?.executor || 'ydisks') === 'yidian' ? 'yidian' : 'ydisks'; // Mode B 发布可带 executor
    await this.cfgRepo.save(cfg);

    const rec = {
      action: `回写商品「${title}」 item_id=${itemId} ¥${price}`,
      ok: 1,
      detail: `share=${cfg.shareUrl || '无'} passcode=${String(body?.passcode || '无')} card_id=${body?.card_id ?? '-'} rule_id=${body?.rule_id ?? '-'}`,
      created_at: new Date().toISOString(),
    };
    await this.logs.add('流水线', rec.action, 1, rec.detail);
    this.recent.unshift(rec);
    this.recent = this.recent.slice(0, 50);
    return { ok: true, goods_id: itemId };
  }

  status() {
    return { recent: this.recent, count: this.recent.length };
  }
}

@Controller()
export class PipelineController {
  constructor(private svc: PipelineService) {}

  @Public()
  @Post('pipeline/callback')
  async callback(@Headers() headers: Record<string, string>, @Body() body: any, @Res() res: any) {
    const r = await this.svc.callbackSafe(headers, body);
    res.status(r.httpStatus).json(r.payload);
  }

  @Get('pipeline/status')
  status() { return this.svc.status(); }
}

@Module({
  imports: [TypeOrmModule.forFeature([Product, DeliveryConfig, BasicConfig, OperationLog]), LogModule],
  controllers: [PipelineController],
  providers: [PipelineService],
  exports: [PipelineService],
})
export class PipelineModule {}
