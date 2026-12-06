import { Body, Controller, Get, Injectable, Module, Post } from '@nestjs/common';
import { InjectRepository, TypeOrmModule } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { HttpException, HttpStatus } from '@nestjs/common';
import { BasicConfig } from '../database/entities';
import { LogService, LogModule } from './log.service';

/**
 * 合规模块（ROADMAP P0.2 违禁词自检器）
 *
 * 背景：闲鱼对虚拟商品（电子资料/网盘链接）执行「关键词+图片OCR+举报」三通道风控，
 * 命中即无警告处罚（限流→限发布7-30天→永久）。本模块在 yidian 侧提供确定性词级防线：
 *   ① /publish/submit 上架提交前硬阻断（命中即拒绝转发 xy 流水线）
 *   ② /publish/check_text 单条文案预检（前端可用）
 *   ③ /compliance/words 词库管理（存 BasicConfig KV banned_words，管理端可维护）
 *
 * 词库默认为调研汇总的四大重灾区：极限词（广告法）/ 医疗功效 / 引流词 / 平台敏感词。
 * xy 侧 AI 文案生成后的自动替换属于 P0.2 第二卡点，需上生产时改 server.py。
 */

/** 默认种子词库：命中即阻断上架（可从管理端增删） */
export const DEFAULT_BANNED_WORDS: string[] = [
  /* 极限词（广告法绝对化用语） */
  '最全', '最新', '最好', '最便宜', '第一', '销量第一', '全网最低', '全网第一',
  '顶级', '极品', '独家', '绝无仅有', '首选', '100%', '完美', '史无前例',
  /* 虚假承诺/永久类 */
  '永久', '终身', '永久更新', '保证', '必过', '错过不再', '秒杀全场',
  /* 引流词（平台最忌讳站外导流） */
  '加微信', '加V', '+V', '微信号', '加QQ', '扫码', '二维码', '看主页', '私我', '加好友',
  /* 平台敏感词（虚拟商品高压线） */
  '网盘直发', '百度网盘', '夸克网盘', '网盘链接', '电子书', '盗版', '内部绝密', '高仿',
  /* 金融风险 */
  '稳赚', '暴利', '躺赚', '日入', '必赚',
  /* 医疗功效 */
  '治疗', '根治', '疗效', '抗癌',
  /* 收紧批 2026-11-29: 医学功效扩展（医书古籍描述高发） */
  '药效', '治愈', '治好', '治愈率', '偏方', '秘方', '药方', '验方', '处方',
  '防病', '治病', '药用', '功效',
  /* 收紧批: 虚拟交付信号词扩展 */
  '素材分享', '数字版', '高清电子', '在线看', '提取码', '压缩包', '解压',
  'U盘发', '硬盘发', '发邮箱',
  /* 收紧批: 宗教实践类（平台强审，宗教典籍描述高发） */
  '开光', '法事', '算命', '看相', '占卜', '抽签', '符咒', '符箓', '驱邪', '超度',
  /* 收紧批 2026-12-06: 封建迷信类（堪舆/术数/命理——平台违规七，卜居秘髓事件） */
  '风水', '堪舆', '相宅', '宅经', '葬书', '阴宅', '阳宅', '择日', '择吉',
  '卜筮', '命理', '八字', '运势', '转运', '辟邪', '镇宅', '占梦', '解梦',
  '灵签', '神数', '玄学', '招财', '改运', '测字', '问卜',
];

const KV_KEY = 'banned_words';
const MAX_WORDS = 500;

/** P0.4 库存来源分级（古籍电子档版权风险）：白名单制——只有标注为安全来源的商品才允许上架/重发布 */
export const SOURCE_TYPES: Record<string, string> = {
  self_scan: '自扫描（自己扫描的古籍）',
  public_scan: '公有域扫描（1911年前原件扫描/无点校白文本）',
  collated: '点校本（出版社点校整理）',
  modern_reprint: '现代整理影印本',
  database: '数据库/商业产品',
};
/** 允许上架的来源（白名单）。点校本/现代整理/数据库=默认禁发（版权红线） */
export const SOURCE_ALLOWED: string[] = ['self_scan', 'public_scan'];

@Injectable()
export class ComplianceService {
  constructor(
    @InjectRepository(BasicConfig) private basicRepo: Repository<BasicConfig>,
  ) {}

  /** 读取词库；首次（无 KV）时落一份种子并返回 */
  async getWords(): Promise<string[]> {
    const row = await this.basicRepo.findOne({ where: { key: KV_KEY } });
    if (!row) {
      await this.basicRepo.save(this.basicRepo.create({ key: KV_KEY, value: JSON.stringify(DEFAULT_BANNED_WORDS) }));
      return [...DEFAULT_BANNED_WORDS];
    }
    try {
      const v = JSON.parse(row.value);
      return Array.isArray(v) ? v.map(String) : [];
    } catch {
      return [];
    }
  }

  /** 保存词库：按行/逗号切分、去重、去空、限量 */
  async saveWords(raw: any): Promise<string[]> {
    const arr = Array.isArray(raw) ? raw : String(raw || '').split(/[\n,，]/);
    const words = [...new Set(arr.map((x: any) => String(x || '').trim()).filter(Boolean))].slice(0, MAX_WORDS);
    let row = await this.basicRepo.findOne({ where: { key: KV_KEY } });
    if (!row) row = this.basicRepo.create({ key: KV_KEY });
    row.value = JSON.stringify(words);
    await this.basicRepo.save(row);
    return words;
  }

  /** 单段文本检查：返回命中的违禁词列表（空 = 通过） */
  async checkText(text: string): Promise<string[]> {
    const words = await this.getWords();
    const t = String(text || '').toLowerCase();
    if (!t) return [];
    return words.filter((w) => t.includes(w.toLowerCase()));
  }

  /** 批量检查上架项（title/name + desc） */
  async checkItems(items: any[]): Promise<{ idx: number; title: string; hits: string[] }[]> {
    const out: { idx: number; title: string; hits: string[] }[] = [];
    for (let i = 0; i < items.length; i++) {
      const it = items[i] || {};
      const title = String(it.title || it.name || '');
      const hits = await this.checkText(`${title}\n${String(it.desc || '')}`);
      if (hits.length) out.push({ idx: i, title: title.slice(0, 30), hits });
    }
    return out;
  }

  /** 上架提交硬 gate：命中即抛 400（HTTP 200 + {status:400,msg} 由全局过滤器包络） */
  async gateItems(items: any[]): Promise<void> {
    const bad = await this.checkItems(items);
    if (!bad.length) return;
    const detail = bad.slice(0, 3).map((b) => `第${b.idx + 1}项「${b.title}」命中：${b.hits.slice(0, 4).join('、')}`).join('；');
    const more = bad.length > 3 ? `（共 ${bad.length} 项命中）` : '';
    throw new HttpException(
      `违禁词阻断${more}：${detail} —— 请修改文案，或在上架中心词库里移除误伤词后重试`,
      HttpStatus.BAD_REQUEST,
    );
  }

  /** P0.4 来源 gate（白名单制）：未标注=禁发；点校本/现代整理/数据库=禁发 */
  gateSources(sources: { idx: number; title: string; source?: string | null }[]): void {
    const bad = sources.filter((s) => !SOURCE_ALLOWED.includes(String(s.source || '').trim()));
    if (!bad.length) return;
    const detail = bad.slice(0, 3).map((b) => {
      const src = String(b.source || '').trim();
      const label = SOURCE_TYPES[src] || (src ? `未知来源(${src})` : '未标注');
      return `第${b.idx + 1}项「${(b.title || '').slice(0, 30)}」${label}`;
    }).join('；');
    const more = bad.length > 3 ? `（共 ${bad.length} 项不合规）` : '';
    throw new HttpException(
      `来源标记阻断${more}：${detail} —— 仅「自扫描 / 公有域扫描」可上架（点校本与现代整理本有版权风险），请先在商品列表批量标注来源`,
      HttpStatus.BAD_REQUEST,
    );
  }
}

@Controller()
export class ComplianceController {
  constructor(private svc: ComplianceService) {}

  @Get('compliance/words')
  async words() {
    const list = await this.svc.getWords();
    return { words: list, count: list.length };
  }

  /** P0.4：来源类型字典（前端下拉用） */
  @Get('compliance/source_types')
  async sourceTypes() {
    return { types: SOURCE_TYPES, allowed: SOURCE_ALLOWED };
  }

  @Post('compliance/words')
  async save(@Body() b: any) {
    const list = await this.svc.saveWords(b?.words ?? b);
    return { count: list.length };
  }
}

@Module({
  imports: [TypeOrmModule.forFeature([BasicConfig]), LogModule],
  providers: [ComplianceService],
  controllers: [ComplianceController],
  exports: [ComplianceService],
})
export class ComplianceModule {}
