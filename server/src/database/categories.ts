/** 内置闲鱼风格三级类目树（静态缓存；真实场景由连接层同步全量类目） */
export interface CategoryNode { value: number; label: string; children?: CategoryNode[] }

export const CATEGORY_TREE: CategoryNode[] = [
  { value: 1, label: '手机', children: [
    { value: 101, label: '手机整机', children: [
      { value: 1011, label: '苹果' }, { value: 1012, label: '华为' }, { value: 1013, label: '小米' },
      { value: 1014, label: 'OPPO/vivo' }, { value: 1015, label: '三星' }, { value: 1016, label: '其他整机' },
    ]},
    { value: 102, label: '手机配件', children: [
      { value: 1021, label: '手机壳' }, { value: 1022, label: '贴膜' }, { value: 1023, label: '充电器/数据线' },
      { value: 1024, label: '电池' },
    ]},
    { value: 103, label: '二手备用机' },
  ]},
  { value: 2, label: '电脑', children: [
    { value: 201, label: '笔记本电脑', children: [
      { value: 2011, label: '游戏本' }, { value: 2012, label: '轻薄本' }, { value: 2013, label: '苹果Mac' },
    ]},
    { value: 202, label: '台式机/主机', children: [
      { value: 2021, label: '整机' }, { value: 2022, label: '显示器' }, { value: 2023, label: 'CPU/显卡' },
    ]},
    { value: 203, label: '电脑外设', children: [
      { value: 2031, label: '键盘' }, { value: 2032, label: '鼠标' }, { value: 2033, label: '耳机' },
    ]},
  ]},
  { value: 3, label: '数码', children: [
    { value: 301, label: '相机/摄像', children: [
      { value: 3011, label: '微单' }, { value: 3012, label: '单反' }, { value: 3013, label: '镜头' },
    ]},
    { value: 302, label: '智能设备', children: [
      { value: 3021, label: '智能手表' }, { value: 3022, label: '智能音箱' }, { value: 3023, label: '无人机' },
    ]},
    { value: 303, label: '游戏设备', children: [
      { value: 3031, label: '游戏机' }, { value: 3032, label: '游戏卡带' }, { value: 3033, label: '手柄' },
    ]},
  ]},
  { value: 4, label: '虚拟服务', children: [
    { value: 401, label: '账号租赁', children: [
      { value: 4011, label: '视频会员' }, { value: 4012, label: '游戏账号' },
    ]},
    { value: 402, label: '代做/代办', children: [
      { value: 4021, label: '设计服务' }, { value: 4022, label: '编程服务' }, { value: 4023, label: '文案写作' },
    ]},
    { value: 403, label: '教育培训', children: [
      { value: 4031, label: '网课资源' }, { value: 4032, label: '题库资料' },
    ]},
  ]},
  { value: 5, label: '服饰', children: [
    { value: 501, label: '男装', children: [{ value: 5011, label: '上衣' }, { value: 5012, label: '裤装' }, { value: 5013, label: '外套' }] },
    { value: 502, label: '女装', children: [{ value: 5021, label: '连衣裙' }, { value: 5022, label: '上衣' }, { value: 5023, label: '裤装/半身裙' }] },
    { value: 503, label: '鞋靴', children: [{ value: 5031, label: '运动鞋' }, { value: 5032, label: '皮鞋' }, { value: 5033, label: '靴子' }] },
  ]},
  { value: 6, label: '家居', children: [
    { value: 601, label: '家具', children: [{ value: 6011, label: '桌椅' }, { value: 6012, label: '柜架' }] },
    { value: 602, label: '家电', children: [{ value: 6021, label: '厨房电器' }, { value: 6022, label: '生活电器' }] },
    { value: 603, label: '家纺布艺' },
  ]},
  { value: 7, label: '图书文创', children: [
    { value: 701, label: '图书', children: [{ value: 7011, label: '教辅考试' }, { value: 7012, label: '小说文艺' }, { value: 7013, label: '漫画' }] },
    { value: 702, label: '文具', children: [{ value: 7021, label: '手账' }, { value: 7022, label: '书写工具' }] },
  ]},
  { value: 8, label: '兴趣爱好', children: [
    { value: 801, label: '模型手办', children: [{ value: 8011, label: '手办' }, { value: 8012, label: '高达模型' }] },
    { value: 802, label: '乐器', children: [{ value: 8021, label: '吉他' }, { value: 8022, label: '键盘乐器' }] },
    { value: 803, label: '收藏品' },
  ]},
  { value: 9, label: '美妆个护', children: [
    { value: 901, label: '彩妆', children: [{ value: 9011, label: '口红' }, { value: 9012, label: '底妆' }] },
    { value: 902, label: '护肤', children: [{ value: 9021, label: '面膜' }, { value: 9022, label: '精华' }] },
  ]},
  { value: 10, label: '其他闲置', children: [
    { value: 1001, label: '母婴用品' }, { value: 1002, label: '运动户外' }, { value: 1003, label: '宠物用品' },
  ]},
];

/** 类目属性（简化实现：按关键词返回常见属性） */
export function categoryProperties(title: string): any[] {
  const t = title || '';
  if (t.includes('会员') || t.includes('账号')) {
    return [
      { name: '会员时长', values: ['月卡', '季卡', '年卡'] },
      { name: '到账方式', values: ['直充到账', '卡密兑换'] },
    ];
  }
  if (t.includes('手机') || t.includes('电脑') || t.includes('本')) {
    return [
      { name: '成色', values: ['全新', '99新', '95新', '9成新', '8成新及以下'] },
      { name: '保修', values: ['店保三个月', '店保一年', '无保修'] },
    ];
  }
  return [
    { name: '成色', values: ['全新', '几乎全新', '轻微使用痕迹'] },
    { name: '发货时效', values: ['24小时内', '48小时内'] },
  ];
}
