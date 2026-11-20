<template>
  <div class="yd-page">
    <!-- 商品概况 -->
    <div class="yd-card">
      <div class="yd-card-title">商品概况</div>
      <div class="yd-toolbar">
        <el-date-picker v-model="range" type="daterange" value-format="YYYY/MM/DD"
          start-placeholder="开始日期" end-placeholder="结束日期" style="width:260px;" />
        <el-button type="primary" :icon="Search" @click="loadAll">查询</el-button>
        <span style="color:#9A9EB8;font-size:12.5px;">默认近 7 天；支付口径=已付款订单</span>
      </div>
      <el-row :gutter="14">
        <el-col v-for="c in cards" :key="c.label" :span="6">
          <div style="background:#F7F7FD;border-radius:12px;padding:14px 16px;">
            <div style="color:var(--yd-ink-2);font-size:12.5px;">{{ c.label }}</div>
            <div style="font-size:26px;font-weight:700;margin-top:4px;">{{ c.value }}</div>
            <div style="font-size:12px;margin-top:2px;" :style="{ color: c.env >= 0 ? '#0FA36B' : '#F56C6C' }">
              环比 {{ c.env >= 0 ? '+' : '' }}{{ c.env }}%
            </div>
          </div>
        </el-col>
      </el-row>
    </div>

    <!-- 商品排行 -->
    <div class="yd-card" style="margin-top:14px;">
      <div class="yd-card-title">商品排行（{{ rank.count || 0 }} 个成交商品）</div>
      <div class="yd-toolbar">
        <el-select v-model="sortBy" style="width:150px" @change="loadRank">
          <el-option label="按成交数量" value="count" />
          <el-option label="按销售金额" value="amount" />
        </el-select>
      </div>
      <el-table :data="rank.list" stripe v-loading="rankLoading">
        <el-table-column label="#" width="50" type="index" />
        <el-table-column label="商品" min-width="260">
          <template #default="{ row }">
            <div style="display:flex;align-items:center;gap:10px;">
              <el-image v-if="row.image" :src="row.image" fit="cover"
                style="width:40px;height:40px;border-radius:6px;flex:none;" :preview-src-list="[row.image]" />
              <div style="min-width:0;">
                <div style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" :title="row.title">{{ row.title }}</div>
                <div class="yd-mono" style="color:#9A9EB8;font-size:11px;">{{ row.goods_id }}</div>
              </div>
            </div>
          </template>
        </el-table-column>
        <el-table-column prop="shop" label="店铺" width="130" show-overflow-tooltip />
        <el-table-column prop="count" label="成交数量" width="100" sortable :sort-by="'count'">
          <template #default="{ row }"><b>{{ row.count }}</b></template>
        </el-table-column>
        <el-table-column label="销售金额" width="110">
          <template #default="{ row }">
            <span style="color:#E8734A;font-weight:600;">¥{{ row.amount.toFixed(2) }}</span>
          </template>
        </el-table-column>
        <el-table-column label="退款数量" width="90">
          <template #default="{ row }">
            <span :style="row.refund_count ? 'color:#F56C6C;font-weight:600;' : ''">{{ row.refund_count || 0 }}</span>
          </template>
        </el-table-column>
      </el-table>
      <el-empty v-if="!rankLoading && !rank.list.length" description="所选时间范围内没有成交商品" />
    </div>
  </div>
</template>

<script setup>
import { ref, computed, onMounted } from 'vue';
import { Search } from '@element-plus/icons-vue';
import http from '../../api';

const range = ref(null);
const overview = ref({ env: {} });
const rank = ref({ list: [], count: 0 });
const rankLoading = ref(false);
const sortBy = ref('count');

const timeParam = () => (range.value && range.value.length === 2 ? range.value.join('-') : undefined);

const cards = computed(() => [
  { label: '支付件数', value: overview.value.paid_count ?? '—', env: overview.value.env?.paid_count ?? 0 },
  { label: '支付金额', value: '¥' + (overview.value.paid_amount ?? 0), env: overview.value.env?.paid_amount ?? 0 },
  { label: '退款件数', value: overview.value.refund_count ?? 0, env: overview.value.env?.refund_count ?? 0 },
  { label: '退款金额', value: '¥' + (overview.value.refund_amount ?? 0), env: overview.value.env?.refund_amount ?? 0 },
]);

async function loadOverview() {
  overview.value = await http.get('/statistic/product/overview', { params: { time: timeParam() } });
}
async function loadRank() {
  rankLoading.value = true;
  try {
    rank.value = await http.get('/statistic/product/rank', { params: { time: timeParam(), sort_by: sortBy.value } });
  } finally { rankLoading.value = false; }
}
function loadAll() { loadOverview(); loadRank(); }

onMounted(loadAll);
</script>
