import {
  Entity, PrimaryColumn, PrimaryGeneratedColumn, Column, Index, CreateDateColumn, UpdateDateColumn,
} from 'typeorm';

/* ============ 后台账号 ============ */
@Entity('admin_user')
export class AdminUser {
  @PrimaryGeneratedColumn({ type: 'integer' })
  id: number;
  @Column({ unique: true })
  account: string;
  @Column()
  pwdHash: string;
  @Column({ default: '' })
  nick: string;
  @Column({ default: '' })
  avatar: string;
  @Column({ type: 'integer', default: 1 })
  tokenVersion: number;
  @CreateDateColumn()
  createdAt: Date;
}

/* ============ 闲鱼店铺（Cookie 池） ============ */
@Entity('shop')
export class Shop {
  @PrimaryGeneratedColumn({ type: 'integer' })
  id: number;
  @Column({ default: '' })
  name: string;          // 店铺名称
  @Column({ unique: true })
  zhanghu: string;       // 店铺账号
  @Column({ type: 'integer', default: 1 })
  status: number;        // 1正常 0禁用
  @Column({ type: 'integer', default: 1 })
  online: number;        // 在线心跳
  @Column({ type: 'text', nullable: true })
  cookieJson: string;
  @Column({ type: 'text', nullable: true })
  tokenJson: string;
  @Column({ type: 'text', nullable: true })
  expiredAt: string;
  @Column({ type: 'text', nullable: true })
  lastHeartAt: string;
  @CreateDateColumn()
  createdAt: Date;
}

/* ============ 商品 ============ */
@Entity('product')
@Index(['nickId'])
export class Product {
  @PrimaryColumn({ type: 'text' })
  goodsId: string;
  @Column({ default: '' })
  nickId: string;                    // 所属店铺账号
  @Column({ type: 'text', default: '' })
  picUrl: string;                    // 主图
  @Column({ type: 'simple-json', nullable: true })
  sliderImage: string[];             // 轮播图
  @Column({ type: 'text', default: '' })
  storeName: string;
  @Column({ type: 'text', default: '' })
  storeInfo: string;
  @Column({ type: 'text', default: '' })
  cateId: string;                    // 类目ID
  @Column({ type: 'simple-json', nullable: true })
  address: number[];                 // 发货地 [省,市,区]
  @Column({ type: 'real', default: 0 })
  price: number;
  @Column({ type: 'real', default: 0 })
  activityPrice: number;             // 活动价/折扣
  @Column({ type: 'text', default: '' })
  fansPriceMin: string;              // 粉丝价
  @Column({ type: 'integer', default: 0 })
  quan: number;                      // 库存
  @Column({ type: 'real', default: 0 })
  freight: number;                   // 运费
  @Column({ type: 'real', default: 0 })
  postage: number;                   // 邮费
  @Column({ type: 'integer', default: 0 })
  isVirtual: number;
  @Column({ type: 'integer', default: 0 })
  virtualType: number;
  /** P0.4 库存来源标记（版权风险分级）：self_scan=自扫描 public_scan=公有域扫描 collated=点校本 modern_reprint=现代整理影印 database=数据库 —— 后三类默认禁发 */
  @Column({ type: 'text', nullable: true })
  sourceType: string | null;
  @Column({ type: 'integer', default: 0 })
  exposure: number;                  // 旧统计口径，不作为真实曝光展示
  @Column({ type: 'integer', default: 0 })
  browse: number;
  @Column({ type: 'text', nullable: true })
  browseCollectedAt: string | null;
  /** 曝光采集时间（官方数据罗盘 showPv 口径） */
  @Column({ type: 'text', nullable: true })
  exposureCollectedAt: string | null;
  /** ===== P2.1 官方数据罗盘成交指标（近1天口径，compassCollectedAt 为准）===== */
  @Column({ type: 'integer', nullable: true })
  chatUv: number | null;               // 询单人数
  @Column({ type: 'integer', nullable: true })
  payByrCnt: number | null;            // 支付人数
  @Column({ type: 'integer', nullable: true })
  payOrdCnt: number | null;            // 支付订单数
  @Column({ type: 'real', nullable: true })
  payAmt: number | null;               // 支付金额（元）
  @Column({ type: 'text', nullable: true })
  payUcvr: string | null;              // 浏览支付转化率（罗盘原样 "27.27%"）
  @Column({ type: 'integer', nullable: true })
  rfdOrdCnt: number | null;            // 发起退款订单数
  @Column({ type: 'real', nullable: true })
  rfdAmt: number | null;               // 发起退款金额（元）
  @Column({ type: 'integer', nullable: true })
  daysOnShelf: number | null;          // 上架天数
  @Column({ type: 'text', nullable: true })
  chnlCate: string | null;             // 类目（行业·一级·二级 归并）
  @Column({ type: 'text', nullable: true })
  compassCollectedAt: string | null;   // 罗盘成交指标采集时间
  @Column({ type: 'integer', default: 1 })
  itemStatus: number;                // 闲鱼侧状态 1出售中 0已下架
  @Column({ type: 'integer', default: 1 })
  isShow: number;                    // 本地显隐
  @Column({ type: 'text', default: '' })
  commandWord: string;               // 口令词
  @Column({ type: 'integer', default: 1 })
  minQty: number;
  @Column({ type: 'integer', default: 0 })
  ficti: number;                     // 虚拟销量
  @Column({ type: 'integer', default: 0 })
  polishingOpen: number;             // 自动擦亮
  @Column({ type: 'text', default: '00:00' })
  polishingTime: string;
  @Column({ type: 'text', nullable: true })
  lastPolishDate: string;            // 最近擦亮日期 YYYY-MM-DD（每日一次去重）
  @Column({ type: 'integer', default: 0 })
  ydisksRule: number;                // 该商品在 Ydisks 侧是否有自动发货规则（0 无 1 有）——
                                     // 无规则的真实商品无人自动发货，列表页以红色标签警示
  @Column({ type: 'integer', default: 0 })
  dsfabuOpen: number;                // 定时发布
  @Column({ type: 'text', default: '' })
  dsfabuTime: string;
  @Column({ type: 'integer', default: 0 })
  presale: number;
  @Column({ type: 'integer', default: 1 })
  presaleDay: number;
  @Column({ type: 'integer', default: 0 })
  isLimit: number;
  @Column({ type: 'integer', default: 0 })
  limitType: number;
  @Column({ type: 'integer', default: 0 })
  limitNum: number;
  @Column({ type: 'real', nullable: true })
  grouponPrice: number;              // 免拼/小刀价（null=未设置）
  @Column({ type: 'text', nullable: true })
  publishTime: string;               // 闲鱼上架时间（来源：xy items.json 档案的 created）
  @CreateDateColumn()
  createdAt: Date;
  @UpdateDateColumn()
  updatedAt: Date;
}

/* ============ 发货配置（每商品一份） ============ */
@Entity('delivery_config')
@Index(['goodsId'], { unique: true })
export class DeliveryConfig {
  @PrimaryGeneratedColumn({ type: 'integer' })
  id: number;
  @Column({ type: 'text' })
  goodsId: string;
  @Column({ type: 'text', default: '' })
  nickId: string;
  @Column({ type: 'integer', default: 0 })
  diskType: number;                  // 发货通道：0=卡卷 1+=网盘类型(1夸克2百度3阿里4天翼)
  @Column({ type: 'text', default: '' })
  wpTxt: string;                     // 网盘内容模板
  @Column({ type: 'text', default: '' })
  cdkTxt: string;                    // 卡卷通道文本
  @Column({ type: 'text', default: '' })
  xmCdkname: string;                 // 卡卷类型名
  @Column({ type: 'integer', nullable: true })
  cdkTypeId: number;                 // 卡卷类型ID（引擎取卡依据）
  @Column({ type: 'integer', default: 1 })
  cdkSendNum: number;                // 发送卡密张数
  @Column({ type: 'simple-json', nullable: true })
  purchaseLimit: { quantity: number; time_limit: number; auto_close: number };
  @Column({ type: 'simple-json', nullable: true })
  shippingEvidence: { open: number; txt: string; images: string[] };
  @Column({ type: 'simple-json', nullable: true })
  goodCommentGift: { open: number; disk_type: number; wp_txt: string; cdk_txt: string; cdk_name: string; cdk_send_num: number };
  @Column({ type: 'simple-json', nullable: true })
  cardHeaderConfig: { open: number; card_mode: string; card_header: string; password_header: string };
  @Column({ type: 'integer', default: 0 })
  seniorOpen: number;
  @Column({ type: 'integer', default: 0 })
  seniorState: number;
  @Column({ type: 'integer', default: 0 })
  addendumState: number;
  @Column({ type: 'text', default: '' })
  addendumTxt: string;
  @Column({ type: 'integer', default: 0 })
  autoOffshelf: number;              // 售罄自动下架
  @Column({ type: 'integer', default: 0 })
  closePendingUpdate: number;
  @Column({ type: 'text', default: '' })
  spec: string;
  @Column({ type: 'integer', default: 0 })
  specType: number;
  @Column({ type: 'text', default: '' })
  kktemplate: string;
  @Column({ type: 'simple-json', nullable: true })
  customForm: any[];
  @Column({ type: 'text', default: '' })
  ids: string;
  @Column({ type: 'integer', default: 0 })
  isShow: number;
  @Column({ type: 'text', default: '' })
  wpStartName: string;
  @Column({ type: 'text', default: '' })
  cdkStartName: string;
  @Column({ type: 'integer', default: 0 })
  cdkChange: number;
  /* ---- xy 网盘流水线整合字段（可空，engine 只读 wp_txt 不依赖这些） ---- */
  @Column({ type: 'text', nullable: true })
  panFid: string;                      // 来源网盘文件/文件夹 fid（补发/重生成分享用）
  @Column({ type: 'text', nullable: true })
  shareUrl: string;                    // 生成的分享链接（管理/校验用）
  @Column({ type: 'text', nullable: true })
  executor: string;                    // 'yidian'=本引擎发货 | 'ydisks'=Ydisks 规则发货(Mode A, 本引擎跳过) | NULL=本地手动
  @CreateDateColumn()
  createdAt: Date;
  @UpdateDateColumn()
  updatedAt: Date;
}

/* ============ 免拼/小刀单 ============ */
@Entity('groupon_order')
export class GrouponOrder {
  @PrimaryGeneratedColumn({ type: 'integer' })
  id: number;
  @Column({ type: 'text', default: '' })
  goodsId: string;
  @Column({ type: 'text', default: '' })
  goodsName: string;
  @Column({ type: 'text', default: '' })
  nick: string;                      // 店铺
  @Column({ type: 'real', default: 0 })
  price: number;                     // 议价金额
  @Column({ type: 'text', default: '' })
  buyerNick: string;
  @Column({ type: 'integer', default: 0 })
  grouponStatus: number;             // 0待刀成 1已达成(已发货) 2已失败
  @Column({ type: 'text', nullable: true })
  orderId: string;
  @CreateDateColumn()
  createdAt: Date;
}

/* ============ 卡卷类型 ============ */
@Entity('cdk_type')
export class CdkType {
  @PrimaryGeneratedColumn({ type: 'integer' })
  id: number;
  @Column({ type: 'text' })
  name: string;
  @Column({ type: 'text', default: '' })
  startName: string;                 // 起始卡号规则
  @Column({ type: 'integer', default: 0 })
  stockWarn: number;                 // 库存预警阈值
  @CreateDateColumn()
  createdAt: Date;
}

/* ============ 卡密 ============ */
@Entity('cdk_card')
@Index(['typeId', 'status'])
@Index(['cardNo'], { unique: true })   // DB层兜底: 并发导入也写不进重复卡号(重复卡会发给两个买家)
export class CdkCard {
  @PrimaryGeneratedColumn({ type: 'integer' })
  id: number;
  @Column({ type: 'integer' })
  typeId: number;
  @Column({ type: 'text', default: '' })
  typeName: string;                  // 类型名快照（防类型删除后无名）
  @Column({ type: 'text' })
  cardNo: string;
  @Column({ type: 'text', default: '' })
  cardPwd: string;
  @Column({ type: 'integer', default: 0 })
  status: number;                    // 0未用 1已用 2作废
  @Column({ type: 'text', nullable: true })
  usedOrderId: string;
  @Column({ type: 'text', nullable: true })
  usedAttemptId: string;             // 领取该卡的唯一发货尝试；退卡必须同时匹配它
  @Column({ type: 'text', nullable: true })
  usedAt: string;
  @CreateDateColumn()
  createdAt: Date;
}

/* ============ 闲鱼订单 ============ */
export const ORDER_STATUS = {
  0: '待付款', 1: '待发货', 2: '待收货', 3: '交易完成', 4: '交易关闭',
  5: '退款中', 6: '退款成功', 7: '买家取消', 8: '支付超时', 9: '交易成功',
} as const;

@Entity('xy_order')
@Index(['orderStatus'])
@Index(['shopNick'])
export class XyOrder {
  @PrimaryColumn({ type: 'text' })
  orderId: string;
  @Column({ type: 'text', default: '' })
  shopNick: string;
  @Column({ type: 'text', default: '' })
  goodsId: string;
  @Column({ type: 'text', default: '' })
  title: string;
  @Column({ type: 'text', default: '' })
  buyerUid: string;
  @Column({ type: 'text', default: '' })
  buyerNick: string;
  @Column({ type: 'text', default: '' })
  buyerPhone: string;
  @Column({ type: 'text', default: '' })
  buyerName: string;
  @Column({ type: 'text', default: '' })
  buyerAddress: string;
  @Column({ type: 'real', default: 0 })
  money: number;                     // 实付
  @Column({ type: 'real', default: 0 })
  pay: number;                       // 原价
  @Column({ type: 'integer', default: 1 })
  totalNum: number;
  @Column({ type: 'text', default: '' })
  skuZhi: string;                    // 规格
  @Column({ type: 'integer', default: 0 })
  orderStatus: number;               // 0-9 见 ORDER_STATUS
  @Column({ type: 'text', nullable: true })
  payTime: string;
  @Column({ type: 'text', nullable: true })
  createTime: string;
  @Column({ type: 'text', nullable: true })
  sendTime: string;
  @Column({ type: 'text', default: '' })
  beizu: string;                     // 备注
  @Column({ type: 'simple-json', nullable: true })
  deliveryContent: any;              // 发货内容快照
  @Column({ type: 'integer', default: 0 })
  rateStatus: number;                // 0未评 1已评
  @Column({ type: 'integer', default: 0 })
  isBargain: number;                 // 小刀单标记
  @Column({ type: 'integer', default: 0 })
  isReal: number;                    // 1=Ydisks 同步的真实闲鱼订单（真实发送/催收的判定依据）
  // 发货尝试/租约：防止并发补发与结果不明时自动重发
  @Column({ type: 'text', default: '' })
  deliveryState: string;             // '' | sending | retryable | blocked | send_unknown | confirm_pending | done
  @Column({ type: 'text', nullable: true })
  deliveryAttemptId: string;
  @Column({ type: 'text', nullable: true })
  deliveryLeaseUntil: string;
  @Column({ type: 'integer', default: 0 })
  deliveryRetryCount: number;
  @Column({ type: 'text', nullable: true })
  deliveryNextRetryAt: string;
  @Column({ type: 'text', nullable: true })
  deliveryLastError: string;
  @Column({ type: 'integer', default: 0 })
  stockDeducted: number;             // 0未预扣 1预扣/结果不明保留 2已最终扣减
  // 好评送礼独立租约，避免并发双送或崩溃后重送
  @Column({ type: 'text', default: '' })
  giftState: string;                 // '' | sending | retryable | send_unknown | done
  @Column({ type: 'text', nullable: true })
  giftAttemptId: string;
  @Column({ type: 'text', nullable: true })
  giftLeaseUntil: string;
  @Column({ type: 'text', nullable: true })
  giftLastError: string;
  @CreateDateColumn()
  createdAt: Date;
}

/* ============ 订单执行日志 ============ */
@Entity('order_log')
@Index(['orderId'])
export class OrderLog {
  @PrimaryGeneratedColumn({ type: 'integer' })
  id: number;
  @Column({ type: 'text', default: '' })
  orderId: string;
  @Column({ type: 'text', default: '' })
  action: string;
  @Column({ type: 'integer', default: 1 })
  ok: number;
  @Column({ type: 'text', default: '' })
  detail: string;
  @CreateDateColumn()
  createdAt: Date;
}

/* ============ 消息模板 ============ */
@Entity('message_template')
export class MessageTemplate {
  @PrimaryGeneratedColumn({ type: 'integer' })
  id: number;
  @Column({ type: 'text' })
  name: string;
  @Column({ type: 'text', default: 'text' })
  type: string;                      // text / image
  @Column({ type: 'text', default: '' })
  content: string;
  @Column({ type: 'text', default: '' })
  imageUrl: string;
  @CreateDateColumn()
  createdAt: Date;
}

/* ============ 自动回复规则 ============ */
@Entity('reply_rule')
export class ReplyRule {
  @PrimaryGeneratedColumn({ type: 'integer' })
  id: number;
  @Column({ type: 'text', default: 'global' })
  scope: string;                     // global / goods
  @Column({ type: 'simple-json', nullable: true })
  goodsIds: string[];
  @Column({ type: 'text', default: 'exact' })
  matchType: string;                 // exact / fuzzy / regex
  @Column({ type: 'text' })
  keyword: string;
  @Column({ type: 'integer', nullable: true })
  replyTemplateId: number;
  @Column({ type: 'text', default: '' })
  replyContent: string;              // 未绑定模板时直接回复
  @Column({ type: 'integer', default: 1 })
  enabled: number;
  @CreateDateColumn()
  createdAt: Date;
}

/* ============ 自动评价配置（单行） ============ */
@Entity('rate_config')
export class RateConfig {
  @PrimaryColumn({ type: 'integer' })
  id: number;                        // 恒为 1
  @Column({ type: 'integer', default: 0 })
  autoRate: number;
  @Column({ type: 'integer', default: 0 })
  autoRateTrigger: number;           // 0发货后立即 1买家好评后
  @Column({ type: 'integer', default: 0 })
  autoRateAnonymous: number;
  @Column({ type: 'text', default: '' })
  rateContent1: string;
  @Column({ type: 'text', default: '' })
  rateContent2: string;
  @Column({ type: 'text', default: '' })
  rateContent3: string;
  @Column({ type: 'integer', default: 0 })
  giftType: number;                  // 0无 1卡卷 2网盘
  @Column({ type: 'integer', default: 0 })
  giftDiskType: number;
  @Column({ type: 'text', default: '' })
  giftCdkTxt: string;
  @Column({ type: 'text', default: '' })
  giftCdkStartName: string;
  @Column({ type: 'text', default: '' })
  giftCdkName: string;
  @Column({ type: 'integer', nullable: true })
  giftCdkTypeId: number;
  @Column({ type: 'integer', default: 1 })
  giftCdkSendNum: number;
  @Column({ type: 'text', default: '' })
  giftWpTxt: string;
  @Column({ type: 'text', default: '' })
  giftWpStartName: string;
  @Column({ type: 'text', default: '' })
  bindGoodsIds: string;              // 逗号分隔，空=全部
}

/* ============ 评价记录 ============ */
@Entity('rate_record')
export class RateRecord {
  @PrimaryGeneratedColumn({ type: 'integer' })
  id: number;
  @Column({ type: 'text', default: '' })
  shopAccount: string;
  @Column({ type: 'text', default: '' })
  orderId: string;
  @Column({ type: 'text', default: '' })
  buyerNick: string;
  @Column({ type: 'text', default: '' })
  buyerAvatar: string;
  @Column({ type: 'integer', default: 5 })
  score: number;
  @Column({ type: 'text', default: '' })
  content: string;
  @Column({ type: 'integer', default: 1 })
  isSeller: number;                  // 1卖家发出(自动评价) 0买家
  @Column({ type: 'integer', default: 0 })
  anonymous: number;
  @Column({ type: 'text', default: '' })
  imagesJson: string;
  @CreateDateColumn()
  createdAt: Date;
}

/* ============ 黑名单 ============ */
@Entity('blacklist')
export class Blacklist {
  @PrimaryGeneratedColumn({ type: 'integer' })
  id: number;
  @Column({ type: 'text' })
  buyerUid: string;
  @Column({ type: 'text', default: '' })
  nick: string;
  @Column({ type: 'text', default: '' })
  reason: string;
  @Column({ type: 'integer', default: 1 })
  autoClose: number;                 // 命中后自动关单
  @CreateDateColumn()
  createdAt: Date;
}

/* ============ 基础配置 KV ============ */
@Entity('basic_config')
export class BasicConfig {
  @PrimaryColumn({ type: 'text' })
  key: string;
  @Column({ type: 'text', default: '' })
  value: string;                     // JSON 字符串
}

/* ============ 通知配置（单行） ============ */
@Entity('notify_config')
export class NotifyConfig {
  @PrimaryColumn({ type: 'integer' })
  id: number;                        // 恒为 1
  @Column({ type: 'text', default: '' })
  bindName: string;
  @Column({ type: 'text', default: '' })
  bindOpenid: string;
  @Column({ type: 'integer', default: 0 })
  binded: number;
  @Column({ type: 'simple-json', nullable: true })
  switches: Record<string, number>;  // shop_offline/deliver_error/buy_vip/vip_expire/cdk_low/platform
}

/* ============ 素材分类 ============ */
@Entity('file_category')
export class FileCategory {
  @PrimaryGeneratedColumn({ type: 'integer' })
  id: number;
  @Column({ type: 'text' })
  name: string;
  @Column({ type: 'integer', default: 0 })
  pid: number;
  @CreateDateColumn()
  createdAt: Date;
}

/* ============ 素材文件 ============ */
@Entity('file')
export class FileItem {
  @PrimaryGeneratedColumn({ type: 'integer' })
  id: number;                        // att_id
  @Column({ type: 'text' })
  url: string;
  @Column({ type: 'text', default: 'image' })
  type: string;                      // image / video
  @Column({ type: 'integer', default: 0 })
  pid: number;
  @Column({ type: 'text', default: '' })
  realName: string;
  @Column({ type: 'integer', default: 0 })
  scanToken: number;
  @CreateDateColumn()
  createdAt: Date;
}

/* ============ 操作日志 ============ */
@Entity('operation_log')
@Index(['module'])
export class OperationLog {
  @PrimaryGeneratedColumn({ type: 'integer' })
  id: number;
  @Column({ type: 'text', default: '' })
  module: string;                    // 自动发货 / 消息发送 / 订单执行 / 卡卷 / 系统
  @Column({ type: 'text', default: '' })
  action: string;
  @Column({ type: 'integer', default: 1 })
  ok: number;
  @Column({ type: 'text', default: '' })
  detail: string;
  @Column({ type: 'integer', default: 0 })
  adminId: number;
  @CreateDateColumn()
  createdAt: Date;
}

export const ALL_ENTITIES = [
  AdminUser, Shop, Product, DeliveryConfig, GrouponOrder, CdkType, CdkCard,
  XyOrder, OrderLog, MessageTemplate, ReplyRule, RateConfig, RateRecord,
  Blacklist, BasicConfig, NotifyConfig, FileCategory, FileItem, OperationLog,
];
