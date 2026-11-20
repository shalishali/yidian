import {
  Controller, Get, Post, Body, Query, Req, Injectable, Module,
  HttpException, HttpStatus,
} from '@nestjs/common';
import { InjectRepository, TypeOrmModule } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Product, OperationLog } from '../database/entities';
import { randomId } from '../common/index';
import { PanService, PanModule } from './pan.module';
import { LogService, LogModule } from './log.service';

/**
 * 商品采集（半自动）—— 竞品搬家工作台
 *
 * 闲鱼无公开商品查询接口、无头渲染被风控拦截，故采用「分享文本解析」模式：
 * 手机闲鱼 App 打开竞品 → 分享→复制 → 粘贴到采集页 → 解析标题/价格/链接
 * → AI 风控闸门（经 xy ai_gate：词表+LLM 分类）→ AI 文案改写（xy ai/describe）
 * → 存草稿商品（下架态）→ 用户到发布表单补图后发布/重发布上闲鱼。
 */
@Injectable()
export class CollectService {
  constructor(
    @InjectRepository(Product) private productRepo: Repository<Product>,
    @InjectRepository(OperationLog) private opRepo: Repository<OperationLog>,
    private pan: PanService,
    private logs: LogService,
  ) {}

  /** 解析闲鱼分享文本：抽标题/价格/链接/item_id */
  parse(text: string) {
    const raw = String(text || '').trim();
    if (!raw) throw new HttpException('请粘贴分享内容', HttpStatus.BAD_REQUEST);
    // 标题：【xxx】 或 「xxx」；分享文本通常以 【标题】开头
    const t = raw.match(/【([^】]{2,60})】/) || raw.match(/\[([^\]]{2,60})\]/);
    const title = t ? t[1].trim() : '';
    // 价格：¥12.3 / 12.30元 / 12块
    const p = raw.match(/(?:¥|￥)\s*(\d+(?:\.\d{1,2})?)|(\d+(?:\.\d{1,2})?)\s*(?:元|块)/);
    const price = p ? Number(p[1] || p[2]) : null;
    // item_id：链接内 id=数字 或纯数字长串
    const idm = raw.match(/[?&]id=(\d{8,})/) || raw.match(/\b(\d{12,20})\b/);
    const itemId = idm ? idm[1] : null;
    const link = (raw.match(/https?:\/\/[^\s，,。"]+/) || [''])[0];
    return {
      raw_length: raw.length,
      title,
      price,
      item_id: itemId,
      link,
      desc_hint: title, // AI 文案输入
      parse_ok: !!(title || itemId),
    };
  }

  /** AI 风控闸门（透传 xy） */
  async aiGate(name: string, desc = '') {
    try {
      return await this.pan.callXy('post', '/api/ai/gate', { name, desc }, 20_000);
    } catch (e: any) {
      return { ok: null, tier: 'error', reason: '风控服务不可达：' + String(e?.message || e).slice(0, 80), category: '' };
    }
  }

  /** AI 文案改写（透传 xy /api/ai/describe） */
  async aiCopy(name: string) {
    const d: any = await this.pan.callXy('post', '/api/ai/describe', { name, files: [] }, 30_000);
    if (!d?.title && !d?.description) throw new HttpException('AI 生成失败（检查 xy 的 llm 配置）', HttpStatus.BAD_REQUEST);
    return { title: d.title || '', description: d.description || '' };
  }

  /** 存为草稿商品（下架态，待补图发布） */
  async saveDraft(body: any, adminId: number) {
    const title = String(body.title || '').trim();
    if (!title) throw new HttpException('标题不能为空', HttpStatus.BAD_REQUEST);
    const goodsId = 'D' + randomId().slice(0, 10); // D=Draft
    const p = this.productRepo.create({
      goodsId,
      nickId: String(body.nick_id || ''),
      storeName: title,
      storeInfo: String(body.description || ''),
      price: Number(body.price || 0),
      quan: Number(body.quan || 99),
      freight: 1,
      isVirtual: 1,
      itemStatus: 0, isShow: 0,   // 草稿态：下架+隐藏（列表"已下架"可见）
      sliderImage: [],
      commandWord: String(body.item_id || ''),  // 记录来源竞品ID
    });
    await this.productRepo.save(p);
    await this.logs.add('商品', `采集存草稿「${title}」`, 1, `来源竞品 ${body.item_id || '手工'}`, adminId);
    return { goods_id: goodsId, next: '/product/edit?id=' + goodsId };
  }
}

@Controller()
export class CollectController {
  constructor(private svc: CollectService) {}

  @Post('collect/parse')
  parse(@Body('text') text: string) { return this.svc.parse(text); }

  @Post('collect/ai_gate')
  aiGate(@Body() b: any) { return this.svc.aiGate(String(b?.name || ''), String(b?.desc || '')); }

  @Post('collect/ai_copy')
  aiCopy(@Body('name') name: string) { return this.svc.aiCopy(name); }

  @Post('collect/save_draft')
  saveDraft(@Body() b: any, @Req() req: any) { return this.svc.saveDraft(b, req.adminId); }
}

@Module({
  imports: [TypeOrmModule.forFeature([Product, OperationLog]), PanModule, LogModule],
  controllers: [CollectController],
  providers: [CollectService],
  exports: [CollectService],
})
export class CollectModule {}
