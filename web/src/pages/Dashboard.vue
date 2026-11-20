<template>
  <div class="yd-page">
    <!-- 筛选器 -->
    <div class="yd-card" style="padding:12px 18px;margin-bottom:14px;">
      <div class="yd-toolbar" style="margin-bottom:0;">
        <span style="color:var(--yd-ink-2);font-size:13px;">统计范围</span>
        <el-date-picker v-model="range" type="daterange" value-format="YYYY/MM/DD"
          start-placeholder="开始日期" end-placeholder="结束日期" style="width:260px;" :clearable="true" />
        <el-select v-model="account" style="width:180px" placeholder="全部店铺" clearable>
          <el-option v-for="s in accounts" :key="s.zhanghu" :label="s.name" :value="s.zhanghu" />
        </el-select>
        <el-button type="primary" :icon="Search" @click="loadAll">查询</el-button>
        <el-button @click="resetFilter">重置</el-button>
        <div class="grow"></div>
        <span style="color:#9A9EB8;font-size:12px;">{{ rangeText }}</span>
      </div>
    </div>

    <!-- 统计卡片 -->
    <el-row :gutter="14">
      <el-col :span="6" v-for="s in statCards" :key="s.label">
        <div class="yd-stat">
          <div class="ico" :style="{ background: s.bg }"><el-icon><component :is="s.icon" /></el-icon></div>
          <div>
            <div class="num">{{ s.value }}</div>
            <div class="lbl">{{ s.label }}</div>
          </div>
        </div>
      </el-col>
    </el-row>

    <!-- 今昨对比 -->
    <el-row :gutter="14" style="margin-top:14px;">
      <el-col :span="24">
        <div class="yd-card">
          <div class="yd-card-title">今日 / 昨日对比</div>
          <el-row>
            <el-col :span="6" v-for="c in compareCells" :key="c.label" style="border-right:1px dashed #ECEBF5;">
              <div style="text-align:center;">
                <div style="color:var(--yd-ink-2);font-size:12px;">{{ c.label }}</div>
                <div style="font-size:20px;font-weight:700;margin:6px 0 2px;">
                  {{ c.today }} <span style="font-size:12px;color:#9A9EB8;">今日</span>
                </div>
                <div style="font-size:13px;color:var(--yd-ink-2);">
                  昨日 {{ c.yesterday }}
                  <el-tag size="small" :type="c.pct > 0 ? 'danger' : 'success'" effect="plain">
                    {{ c.pct > 0 ? '+' : '' }}{{ c.pct }}%
                  </el-tag>
                </div>
              </div>
              <el-divider v-if="false" />
            </el-col>
          </el-row>
        </div>
      </el-col>
    </el-row>

    <!-- 图表 -->
    <el-row :gutter="14" style="margin-top:14px;">
      <el-col :span="14">
        <div class="yd-card">
          <div class="yd-card-title">近 24 小时交易趋势</div>
          <div ref="trendRef" style="height:300px;"></div>
        </div>
      </el-col>
      <el-col :span="10">
        <div class="yd-card">
          <div class="yd-card-title">店铺销量占比</div>
          <div ref="channelRef" style="height:300px;"></div>
        </div>
      </el-col>
    </el-row>

    <el-row :gutter="14" style="margin-top:14px;">
      <el-col :span="10">
        <div class="yd-card">
          <div class="yd-card-title">订单状态分布</div>
          <div ref="typeRef" style="height:260px;"></div>
        </div>
      </el-col>
      <el-col :span="14">
        <div class="yd-card">
          <div class="yd-card-title">系统通知</div>
          <el-timeline style="padding:8px 4px 0;">
            <el-timeline-item v-for="n in notices" :key="n.id" :timestamp="n.time" placement="top">
              <b>{{ n.title }}</b>
              <div style="color:var(--yd-ink-2);margin-top:4px;">{{ n.content }}</div>
            </el-timeline-item>
          </el-timeline>
        </div>
      </el-col>
    </el-row>
  </div>
</template>

<script setup>
import { ref, onMounted, computed } from 'vue';
import * as echarts from 'echarts';
import { Search } from '@element-plus/icons-vue';
import { ElMessage } from 'element-plus';
import http from '../api';

const basic = ref({ order_count: 0, sales_amount: 0, pending_ship: 0, refunding: 0 });
const detailed = ref({ today: {}, yesterday: {}, compare: {} });
const notices = ref([]);

/* 筛选器：时间范围 + 店铺账号（time=YYYY/MM/DD-YYYY/MM/DD&account=） */
const range = ref(null);
const account = ref('');
const accounts = ref([]);
const rangeText = computed(() => {
  const acc = account.value ? ` · ${accounts.value.find((a) => a.zhanghu === account.value)?.name || account.value}` : ' · 全部店铺';
  return (range.value?.length === 2 ? `${range.value[0]} ~ ${range.value[1]}` : '近 30 天') + acc;
});

function statParams() {
  const p = {};
  if (range.value?.length === 2) p.time = `${range.value[0]}-${range.value[1]}`;
  if (account.value) p.account = account.value;
  return p;
}

function resetFilter() {
  range.value = null;
  account.value = '';
  loadAll();
}

const statCards = computed(() => [
  { label: '订单量（30天）', value: basic.value.order_count, icon: 'Tickets', bg: 'linear-gradient(135deg,#6C5CE7,#9B8FF0)' },
  { label: '销售额（30天）', value: '¥' + basic.value.sales_amount, icon: 'Wallet', bg: 'linear-gradient(135deg,#0FA36B,#5AD79B)' },
  { label: '待发货订单', value: basic.value.pending_ship, icon: 'Van', bg: 'linear-gradient(135deg,#E8734A,#F5A56B)' },
  { label: '退款中订单', value: basic.value.refunding, icon: 'RefreshLeft', bg: 'linear-gradient(135deg,#4A7BD8,#7BA6EE)' },
]);

const compareCells = computed(() => {
  const t = detailed.value.today || {};
  const y = detailed.value.yesterday || {};
  const c = detailed.value.compare || {};
  return [
    { label: '订单量', today: t.order_count ?? 0, yesterday: y.order_count ?? 0, pct: c.order_count ?? 0 },
    { label: '销售额', today: '¥' + (t.sales_amount ?? 0), yesterday: '¥' + (y.sales_amount ?? 0), pct: c.sales_amount ?? 0 },
    { label: '已发货', today: t.shipped_count ?? 0, yesterday: y.shipped_count ?? 0, pct: c.shipped_count ?? 0 },
    { label: '退款', today: t.refund_count ?? 0, yesterday: y.refund_count ?? 0, pct: c.refund_count ?? 0 },
  ];
});

const trendRef = ref();
const channelRef = ref();
const typeRef = ref();
let trendChart = null;

async function loadAll() {
  const params = statParams();
  let b, d, trend, channel, type, notice;
  try {
    ([b, d, trend, channel, type, notice] = await Promise.all([
      http.get('/statistic/order/get_basic', { params }),
      http.get('/statistic/order/get_detailed_stats', { params }),
      http.get('/statistic/order/get_trend', { params }),
      http.get('/statistic/order/get_channel', { params }),
      http.get('/statistic/order/get_type', { params }),
      http.get('/home/notification'),
    ]));
  } catch {
    ElMessage.error('统计数据加载失败，请刷新重试');
    return;
  }
  basic.value = b;
  detailed.value = d;
  notices.value = (notice || []).map((n, i) => ({ ...n, id: i }));

  const mk = (el) => echarts.init(el);
  trendChart?.dispose();
  trendChart = mk(trendRef.value);
  trendChart.setOption({
    tooltip: { trigger: 'axis' },
    grid: { left: 46, right: 20, top: 30, bottom: 28 },
    xAxis: { type: 'category', data: trend.map((t) => t.hour) },
    yAxis: [
      { type: 'value', name: '金额' },
      { type: 'value', name: '单量', minInterval: 1 },
    ],
    series: [
      { name: '销售额', type: 'line', smooth: true, data: trend.map((t) => t.amount), areaStyle: { opacity: 0.12 }, color: '#6C5CE7' },
      { name: '订单量', type: 'bar', yAxisIndex: 1, barWidth: 8, data: trend.map((t) => t.count), color: '#FFB020' },
    ],
  });

  mk(channelRef.value).setOption({
    tooltip: { trigger: 'item' },
    legend: { bottom: 0, type: 'scroll' },
    series: [{
      type: 'pie', radius: ['42%', '68%'], center: ['50%', '44%'],
      itemStyle: { borderRadius: 6, borderWidth: 2, borderColor: '#fff' },
      // 小占比(<3%)不显示标签防重叠，长名截断防溢出；图例兜底
      label: { formatter: (v) => (v.percent < 3 ? '' : (v.name.length > 8 ? v.name.slice(0, 8) + '…' : v.name) + ' ' + v.percent + '%') },
      labelLayout: { hideOverlap: true, moveOverlap: 'shiftY' },
      data: channel.length ? channel : [{ name: '暂无数据', value: 1 }],
      color: ['#6C5CE7', '#0FA36B', '#FFB020', '#E8734A', '#4A7BD8'],
    }],
  });

  mk(typeRef.value).setOption({
    tooltip: { trigger: 'item' },
    legend: { bottom: 0, type: 'scroll' },
    series: [{
      type: 'pie', radius: '56%', center: ['50%', '42%'],
      label: { formatter: (v) => (v.percent < 3 ? '' : v.name + ' ' + v.percent + '%') },
      labelLayout: { hideOverlap: true, moveOverlap: 'shiftY' },
      data: type.length ? type : [{ name: '暂无数据', value: 1 }],
      color: ['#6C5CE7', '#9B8FF0', '#0FA36B', '#5AD79B', '#FFB020', '#E8734A', '#4A7BD8', '#7BA6EE', '#B8BDD4', '#3A4A6B'],
    }],
  });
}

window.addEventListener('resize', () => trendChart?.resize());

onMounted(async () => {
  try {
    accounts.value = await http.get('/statistic/product/get_shop_accounts');
    await loadAll();
  } catch (e) {
    console.error('[dashboard] 初始化失败', e);
    ElMessage.error('看板初始化失败，请刷新重试');
  }
});
</script>
