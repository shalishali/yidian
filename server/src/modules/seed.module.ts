import { Injectable, Module, OnModuleInit } from '@nestjs/common';
import { InjectRepository, TypeOrmModule } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import * as fs from 'fs';
import * as path from 'path';
import * as crypto from 'crypto';
import { hashPwd } from './auth.module';
import {
  AdminUser, Shop, Product, DeliveryConfig, GrouponOrder, CdkType, CdkCard,
  XyOrder, OrderLog, MessageTemplate, ReplyRule, RateConfig, RateRecord,
  Blacklist, BasicConfig, NotifyConfig, FileCategory, FileItem,
} from '../database/entities';

/* 确定性伪随机（每次种子结果一致） */
function mulberry32(seed: number) {
  return () => {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

import { DATA_DIR, UPLOAD_DIR } from '../common/paths';

function seedImage(name: string, c1: string, c2: string): string {
  if (!fs.existsSync(UPLOAD_DIR)) fs.mkdirSync(UPLOAD_DIR, { recursive: true });
  const file = `seed_${name}.svg`;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="600" height="600"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${c1}"/><stop offset="1" stop-color="${c2}"/></linearGradient></defs><rect width="600" height="600" fill="url(#g)"/><text x="300" y="300" text-anchor="middle" font-size="64" fill="#ffffff" opacity="0.9" font-weight="bold">${name}</text><text x="300" y="370" text-anchor="middle" font-size="26" fill="#ffffff" opacity="0.7">演示商品图</text></svg>`;
  fs.writeFileSync(path.join(UPLOAD_DIR, file), svg);
  return '/uploads/' + file;
}

@Injectable()
export class SeedService implements OnModuleInit {
  constructor(
    @InjectRepository(AdminUser) private userRepo: Repository<AdminUser>,
    @InjectRepository(Shop) private shopRepo: Repository<Shop>,
    @InjectRepository(Product) private productRepo: Repository<Product>,
    @InjectRepository(DeliveryConfig) private cfgRepo: Repository<DeliveryConfig>,
    @InjectRepository(GrouponOrder) private grouponRepo: Repository<GrouponOrder>,
    @InjectRepository(CdkType) private cdkTypeRepo: Repository<CdkType>,
    @InjectRepository(CdkCard) private cdkCardRepo: Repository<CdkCard>,
    @InjectRepository(XyOrder) private orderRepo: Repository<XyOrder>,
    @InjectRepository(OrderLog) private orderLogRepo: Repository<OrderLog>,
    @InjectRepository(MessageTemplate) private tplRepo: Repository<MessageTemplate>,
    @InjectRepository(ReplyRule) private ruleRepo: Repository<ReplyRule>,
    @InjectRepository(RateConfig) private rateCfgRepo: Repository<RateConfig>,
    @InjectRepository(RateRecord) private rateRepo: Repository<RateRecord>,
    @InjectRepository(Blacklist) private blackRepo: Repository<Blacklist>,
    @InjectRepository(BasicConfig) private basicRepo: Repository<BasicConfig>,
    @InjectRepository(NotifyConfig) private notifyRepo: Repository<NotifyConfig>,
    @InjectRepository(FileCategory) private fileCatRepo: Repository<FileCategory>,
    @InjectRepository(FileItem) private fileRepo: Repository<FileItem>,
  ) {}

  async onModuleInit() {
    const adminCount = await this.userRepo.count();
    if (adminCount > 0) return; // 已初始化
    console.log('[yidian] 首次启动，初始化种子数据…');

    /* 管理员：优先 env，未提供则生成强随机密码并落地到仅本机可读文件 */
    const envPwd = process.env.ADMIN_INIT_PASSWORD || '';
    const useEnvPwd = envPwd.length > 0;
    const initialPwd = useEnvPwd ? envPwd : crypto.randomBytes(24).toString('base64url');
    let pwdFile = '';
    if (!useEnvPwd) {
      fs.mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });
      pwdFile = path.join(DATA_DIR, 'initial_admin.txt');
      fs.writeFileSync(pwdFile, [
        'account: admin',
        `password: ${initialPwd}`,
        `created_at: ${new Date().toISOString()}`,
        '请登录后立即修改密码，并删除本文件。',
        '',
      ].join('\n'), { encoding: 'utf8', mode: 0o600 });
      try { fs.chmodSync(pwdFile, 0o600); } catch {}
    }
    await this.userRepo.save(this.userRepo.create({
      account: 'admin', pwdHash: hashPwd(initialPwd), nick: '管理员', avatar: '',
    }));
    if (!useEnvPwd) {
      console.log(`[yidian] 管理员初始密码已写入仅本机可读文件：${pwdFile}（请登录后修改密码并删除该文件）`);
    } else {
      console.log('[yidian] 管理员初始密码来自 ADMIN_INIT_PASSWORD（请登录后修改）');
    }

    /* 基础配置 */
    const kv = async (key: string, value: any) =>
      this.basicRepo.save(this.basicRepo.create({ key, value: JSON.stringify(value) }));
    await kv('basics', { automatic_shipping: 1, free_reply: 1, seeking_flowers: 1 });
    await kv('shield', { enabled: 0, auto_close_order: 0 });
    await kv('shipping_declaration', { template: '亲爱的{用户名称}，您的订单{订单编号}已自动发货，查看发货声明：{发货声明链接}' });
    await this.notifyRepo.save(this.notifyRepo.create({
      id: 1, binded: 0, bindName: '', bindOpenid: '',
      switches: { shop_offline: 1, deliver_error: 1, buy_vip: 0, vip_expire: 1, cdk_low: 1, platform: 1 },
    }));

    /* 店铺：演示档案强制离线，不伪造心跳/过期时间 */
    const shops = await this.shopRepo.save([
      this.shopRepo.create({ name: '星辰数码小店', zhanghu: 'xy_star_2024', status: 1, online: 0 }),
      this.shopRepo.create({ name: '白露杂货铺', zhanghu: 'xy_bailu_2024', status: 1, online: 0 }),
    ]);

    /* 卡卷类型 + 卡密 */
    const tMonth = await this.cdkTypeRepo.save(this.cdkTypeRepo.create({ name: '视频会员月卡', startName: 'VIPM', stockWarn: 10 }));
    const tSeason = await this.cdkTypeRepo.save(this.cdkTypeRepo.create({ name: '视频会员季卡', startName: 'VIPS', stockWarn: 5 }));
    const rnd = mulberry32(20261115);
    const cards: CdkCard[] = [];
    for (let i = 0; i < 120; i++) {
      cards.push(this.cdkCardRepo.create({
        typeId: tMonth.id, typeName: tMonth.name,
        cardNo: `VIPM${String(100000 + i)}`,
        cardPwd: String(Math.floor(rnd() * 900000) + 100000), status: 0,
      }));
    }
    for (let i = 0; i < 15; i++) {
      cards.push(this.cdkCardRepo.create({
        typeId: tSeason.id, typeName: tSeason.name,
        cardNo: `VIPS${String(200000 + i)}`,
        cardPwd: String(Math.floor(rnd() * 900000) + 100000), status: 0,
      }));
    }
    await this.cdkCardRepo.save(cards);

    /* 商品（4 个演示品） */
    const img1 = seedImage('视频会员', '#5B8DEF', '#6C5CE7');
    const img2 = seedImage('PS游戏兑换', '#E8734A', '#F09819');
    const img3 = seedImage('设计素材包', '#0FA36B', '#38EF7D');
    const img4 = seedImage('键盘', '#3A4A6B', '#57707F');
    const mkProduct = (goodsId: string, nickId: string, name: string, img: string, cateId: string, price: number, quan: number, virtual: number, opts: any = {}): Product =>
      this.productRepo.create({
        goodsId, nickId, picUrl: img, sliderImage: [img], storeName: name,
        storeInfo: `${name}\n自动发货，拍下秒发！\n售后问题联系客服。`,
        cateId, address: [23, 274, 2728], price, quan, freight: 1, postage: 0,
        isVirtual: virtual, exposure: Math.floor(rnd() * 8000), browse: Math.floor(rnd() * 2500),
        itemStatus: 1, isShow: 1, minQty: 1,
        grouponPrice: opts.groupon ?? null, ...opts,
      } as any) as unknown as Product;
    const p1 = await this.productRepo.save(mkProduct('L1000000001', shops[0].zhanghu, '视频会员月卡 直充秒发', img1, '4011', 5.9, 999, 1));
    const p2 = await this.productRepo.save(mkProduct('L1000000002', shops[0].zhanghu, 'PS热门游戏数字兑换码', img2, '3032', 39.9, 50, 1, { grouponPrice: 35 }));
    const p3 = await this.productRepo.save(mkProduct('L1000000003', shops[1].zhanghu, '千套设计素材网盘打包', img3, '4021', 9.9, 200, 1));
    const p4 = await this.productRepo.save(mkProduct('L1000000004', shops[1].zhanghu, '98新机械键盘 实体发货', img4, '2031', 129, 3, 0));

    /* 发货配置：p1 卡卷 / p3 网盘 / p2 卡卷 */
    await this.cfgRepo.save(this.cfgRepo.create({
      goodsId: p1.goodsId, nickId: p1.nickId, diskType: 0,
      cdkTxt: '', xmCdkname: tMonth.name, cdkTypeId: tMonth.id, cdkSendNum: 1,
      purchaseLimit: { quantity: 3, time_limit: 24, auto_close: 0 },
      shippingEvidence: { open: 0, txt: '', images: [] },
      goodCommentGift: { open: 0, disk_type: 1, wp_txt: '', cdk_txt: '', cdk_name: '', cdk_send_num: 1 },
      cardHeaderConfig: { open: 1, card_mode: 'password_only', card_header: '卡号信息', password_header: '请及时保存' },
      addendumState: 1, addendumTxt: '有问题随时联系，感谢支持～',
      autoOffshelf: 0, customForm: [],
    }));
    await this.cfgRepo.save(this.cfgRepo.create({
      goodsId: p2.goodsId, nickId: p2.nickId, diskType: 0,
      cdkTxt: '', xmCdkname: tSeason.name, cdkTypeId: tSeason.id, cdkSendNum: 1,
      purchaseLimit: { quantity: 0, time_limit: 0, auto_close: 0 },
      shippingEvidence: { open: 0, txt: '', images: [] },
      goodCommentGift: { open: 0, disk_type: 1, wp_txt: '', cdk_txt: '', cdk_name: '', cdk_send_num: 1 },
      cardHeaderConfig: { open: 0, card_mode: 'password_only', card_header: '', password_header: '' },
      addendumState: 0, addendumTxt: '', autoOffshelf: 1, customForm: [],
    }));
    await this.cfgRepo.save(this.cfgRepo.create({
      goodsId: p3.goodsId, nickId: p3.nickId, diskType: 1,
      wpTxt: '夸克网盘：https://pan.quark.cn/s/demo12345 提取码：ab12',
      purchaseLimit: { quantity: 0, time_limit: 0, auto_close: 0 },
      shippingEvidence: { open: 1, txt: '发货凭证见截图', images: [] },
      goodCommentGift: { open: 1, disk_type: 1, wp_txt: '好评回馈：https://pan.quark.cn/s/gift888 提取码：good', cdk_txt: '', cdk_name: '', cdk_send_num: 1 },
      cardHeaderConfig: { open: 0, card_mode: 'password_only', card_header: '', password_header: '' },
      addendumState: 1, addendumTxt: '素材持续更新，收藏店铺不迷路～',
      autoOffshelf: 1, customForm: [],
    }));

    /* 订单：7 天分布、多状态 */
    const products = [p1, p2, p3, p4];
    const buyers = ['柠檬不酸', '夜风轻拂', '山高水长', '奶盖不加糖', '数码控小王', '爱钓鱼的猫', 'momo酱', '风继续吹'];
    const statusPool = [1, 2, 2, 3, 3, 9, 9, 2, 3, 5, 0, 8, 4, 7, 6];
    const orders: XyOrder[] = [];
    for (let i = 0; i < 90; i++) {
      const p = products[Math.floor(rnd() * products.length)];
      const daysAgo = Math.floor(rnd() * 7);
      const hoursAgo = Math.floor(rnd() * 24);
      const created = new Date(Date.now() - daysAgo * 86400_000 - hoursAgo * 3600_000 - Math.floor(rnd() * 3600_000));
      const status = statusPool[Math.floor(rnd() * statusPool.length)];
      const num = rnd() > 0.85 ? 2 : 1;
      const paid = [0, 4, 7, 8].includes(status);
      orders.push(this.orderRepo.create({
        orderId: String(2880000000000 + Math.floor(rnd() * 8e11)),
        shopNick: p.nickId, goodsId: p.goodsId, title: p.storeName,
        buyerUid: 'u_' + Math.floor(rnd() * 900000 + 100000),
        buyerNick: buyers[Math.floor(rnd() * buyers.length)],
        money: paid ? 0 : Math.round(p.price * num * 10) / 10,
        pay: Math.round(p.price * num * 10) / 10, totalNum: num,
        orderStatus: status,
        createTime: created.toISOString(),
        payTime: paid ? null : new Date(created.getTime() + 120_000).toISOString(),
        sendTime: [2, 3, 9].includes(status) ? new Date(created.getTime() + 240_000).toISOString() : null,
        beizu: rnd() > 0.9 ? '老客户，多送一张' : '',
      }));
    }
    await this.orderRepo.save(orders);

    /* 评价记录 */
    const rateCfg = await this.rateCfgRepo.save(this.rateCfgRepo.create({
      id: 1, autoRate: 0, autoRateTrigger: 0, autoRateAnonymous: 0,
      rateContent1: '买家很爽快，好评！', rateContent2: '愉快的交易，感谢支持～', rateContent3: '靠谱买家，推荐！',
      giftType: 0, bindGoodsIds: '',
    }));
    const done = orders.filter((o) => [3, 9].includes(o.orderStatus)).slice(0, 12);
    await this.rateRepo.save(done.map((o) => this.rateRepo.create({
      shopAccount: o.shopNick, orderId: o.orderId, buyerNick: o.buyerNick,
      score: 5, content: ['发货很快，秒到！', '不错的卖家', '第二次购买了', '很好用'][Math.floor(rnd() * 4)],
      isSeller: Math.floor(rnd() * 2), anonymous: 0,
    })));

    /* 免拼单 */
    await this.grouponRepo.save([
      this.grouponRepo.create({ goodsId: p2.goodsId, goodsName: p2.storeName, nick: p2.nickId, price: 32, buyerNick: '夜风轻拂', grouponStatus: 0 }),
      this.grouponRepo.create({ goodsId: p2.goodsId, goodsName: p2.storeName, nick: p2.nickId, price: 34.9, buyerNick: 'momo酱', grouponStatus: 1, orderId: orders[3].orderId }),
      this.grouponRepo.create({ goodsId: p2.goodsId, goodsName: p2.storeName, nick: p2.nickId, price: 20, buyerNick: '数码控小王', grouponStatus: 2 }),
    ]);

    /* 消息模板 + 回复规则 */
    const tpl1 = await this.tplRepo.save(this.tplRepo.create({ name: '发货说明', type: 'text', content: '亲，本店全部商品自动发货，付款后 10 秒内发送卡密/链接，请留意聊天消息哦～' }));
    await this.tplRepo.save(this.tplRepo.create({ name: '售后话术', type: 'text', content: '亲，收到问题啦！如卡密无法使用请回复「换卡」，客服看到后第一时间处理（一般 10 分钟内）' }));
    await this.ruleRepo.save([
      this.ruleRepo.create({ scope: 'global', matchType: 'exact', keyword: '怎么发货', replyTemplateId: tpl1.id, replyContent: '', enabled: 1 }),
      this.ruleRepo.create({ scope: 'global', matchType: 'fuzzy', keyword: '卡密', replyContent: '亲，如卡密有问题请直接回复「换卡」，马上为您处理！', enabled: 1 }),
      this.ruleRepo.create({ scope: 'global', matchType: 'regex', keyword: '(什么时候|多久).*(发货|到)', replyContent: '自动发货商品付款后秒发；实体商品 24 小时内发出～', enabled: 1 }),
    ]);

    /* 黑名单 / 素材分类 */
    await this.blackRepo.save(this.blackRepo.create({ buyerUid: 'u_666888', nick: '恶意买家A', reason: '多次恶意退款', autoClose: 1 }));
    const cat1 = await this.fileCatRepo.save(this.fileCatRepo.create({ name: '商品主图' }));
    await this.fileCatRepo.save(this.fileCatRepo.create({ name: '详情素材' }));
    await this.fileRepo.save([p1, p3].map((p) => this.fileRepo.create({
      url: p.picUrl, type: 'image', pid: cat1.id, realName: p.storeName + '.svg',
    })));

    console.log('[yidian] 种子数据完成：2 演示店铺（离线） · 4 商品 · 3 发货配置 · 135 卡密 · 90 订单');
  }
}

@Module({
  imports: [TypeOrmModule.forFeature([
    AdminUser, Shop, Product, DeliveryConfig, GrouponOrder, CdkType, CdkCard,
    XyOrder, OrderLog, MessageTemplate, ReplyRule, RateConfig, RateRecord,
    Blacklist, BasicConfig, NotifyConfig, FileCategory, FileItem,
  ])],
  providers: [SeedService],
})
export class SeedModule {}
