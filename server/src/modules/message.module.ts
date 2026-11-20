import {
  Controller, Get, Post, Query, Body, Param, HttpException, HttpStatus,
  Injectable, Module,
} from '@nestjs/common';
import { InjectRepository, TypeOrmModule } from '@nestjs/typeorm';
import { Repository, In } from 'typeorm';
import { MessageTemplate, ReplyRule } from '../database/entities';
import { EngineService, EngineModule } from './engine.module';

@Injectable()
export class MessageService {
  constructor(
    @InjectRepository(MessageTemplate) private tplRepo: Repository<MessageTemplate>,
    @InjectRepository(ReplyRule) private ruleRepo: Repository<ReplyRule>,
    private engine: EngineService,
  ) {}

  async templates(q: any) {
    const page = Math.max(1, Number(q.page || 1));
    const limit = Math.min(100, Number(q.limit || 10));
    const [list, count] = await this.tplRepo.findAndCount({
      order: { id: 'DESC' }, skip: (page - 1) * limit, take: limit,
    });
    return {
      list: list.map((t) => ({
        id: t.id, name: t.name, type: t.type,
        content: t.type === 'image' ? t.imageUrl : t.content,
        image_url: t.imageUrl, created_at: t.createdAt,
      })),
      count,
    };
  }

  async saveTemplate(body: any) {
    const name = String(body.name || '').trim();
    if (!name) throw new HttpException('模板名称不能为空', HttpStatus.BAD_REQUEST);
    const type = body.type === 'image' ? 'image' : 'text';
    if (type === 'text' && !String(body.content || '').trim()) throw new HttpException('文本模板内容不能为空', HttpStatus.BAD_REQUEST);
    if (type === 'image' && !String(body.image_url || '').trim()) throw new HttpException('图片模板需上传图片', HttpStatus.BAD_REQUEST);
    if (body.id) {
      const t = await this.tplRepo.findOne({ where: { id: Number(body.id) } });
      if (!t) throw new HttpException('模板不存在', HttpStatus.BAD_REQUEST);
      Object.assign(t, { name, type, content: String(body.content || ''), imageUrl: String(body.image_url || '') });
      await this.tplRepo.save(t);
      return t;
    }
    const t = this.tplRepo.create({ name, type, content: String(body.content || ''), imageUrl: String(body.image_url || '') });
    return this.tplRepo.save(t);
  }

  async deleteTemplate(id: number) {
    await this.tplRepo.delete(id);
    // 解绑引用该模板的规则
    const rules = await this.ruleRepo.find({ where: { replyTemplateId: id } });
    for (const r of rules) { r.replyTemplateId = null; r.replyContent = r.replyContent || ''; await this.ruleRepo.save(r); }
    return '删除成功';
  }

  async rules(q: any) {
    const page = Math.max(1, Number(q.page || 1));
    const limit = Math.min(100, Number(q.limit || 10));
    const [list, count] = await this.ruleRepo.findAndCount({
      order: { id: 'DESC' }, skip: (page - 1) * limit, take: limit,
    });
    const tpls = list.some((r) => r.replyTemplateId)
      ? await this.tplRepo.find({ where: { id: In(list.filter((r) => r.replyTemplateId).map((r) => r.replyTemplateId)) } })
      : [];
    const tplMap = new Map(tpls.map((t) => [t.id, t]));
    return {
      list: list.map((r) => ({
        id: r.id, scope: r.scope, goods_ids: r.goodsIds || [],
        match_type: r.matchType, keyword: r.keyword,
        reply_template_id: r.replyTemplateId,
        reply_template_name: r.replyTemplateId ? tplMap.get(r.replyTemplateId)?.name || '(已删)' : null,
        reply_content: r.replyContent, enabled: r.enabled, created_at: r.createdAt,
      })),
      count,
    };
  }

  async saveRule(body: any) {
    const keyword = String(body.keyword || '').trim();
    if (!keyword) throw new HttpException('关键词不能为空', HttpStatus.BAD_REQUEST);
    const matchType = ['exact', 'fuzzy', 'regex'].includes(body.match_type) ? body.match_type : 'fuzzy';
    if (matchType === 'regex') {
      try { new RegExp(keyword); } catch { throw new HttpException('正则表达式语法错误', HttpStatus.BAD_REQUEST); }
    }
    const payload: any = {
      scope: body.scope === 'goods' ? 'goods' : 'global',
      goodsIds: Array.isArray(body.goods_ids) ? body.goods_ids : [],
      matchType, keyword,
      replyTemplateId: body.reply_template_id ? Number(body.reply_template_id) : null,
      replyContent: String(body.reply_content || ''),
      enabled: body.enabled === undefined || body.enabled === 1 ? 1 : 0,
    };
    if (!payload.replyTemplateId && !payload.replyContent) {
      throw new HttpException('需绑定回复模板或填写直接回复内容', HttpStatus.BAD_REQUEST);
    }
    if (body.id) {
      const r = await this.ruleRepo.findOne({ where: { id: Number(body.id) } });
      if (!r) throw new HttpException('规则不存在', HttpStatus.BAD_REQUEST);
      Object.assign(r, payload);
      return this.ruleRepo.save(r);
    }
    return this.ruleRepo.save(this.ruleRepo.create(payload));
  }

  async deleteRule(id: number) {
    await this.ruleRepo.delete(id);
    return '删除成功';
  }

  /** 规则试跑 */
  async testRule(body: any) {
    return this.engine.matchReply(String(body.content || ''), body.goods_id);
  }
}

@Controller()
export class MessageController {
  constructor(private svc: MessageService) {}

  @Get('home/Messagemt/list')
  templates(@Query() q: any) { return this.svc.templates(q); }

  @Post('home/Messagemt/save')
  saveTpl(@Body() b: any) { return this.svc.saveTemplate(b); }

  @Post('home/Messagemt/delete/:id')
  delTpl(@Param('id') id: string) { return this.svc.deleteTemplate(Number(id)); }

  @Get('home/reply_rule/list')
  rules(@Query() q: any) { return this.svc.rules(q); }

  @Post('home/reply_rule/save')
  saveRule(@Body() b: any) { return this.svc.saveRule(b); }

  @Post('home/reply_rule/delete/:id')
  delRule(@Param('id') id: string) { return this.svc.deleteRule(Number(id)); }

  @Post('home/reply_rule/test')
  testRule(@Body() b: any) { return this.svc.testRule(b); }
}

@Module({
  imports: [TypeOrmModule.forFeature([MessageTemplate, ReplyRule]), EngineModule],
  controllers: [MessageController],
  providers: [MessageService],
  exports: [MessageService],
})
export class MessageModule {}
