<template>
  <div class="yd-page">
    <div class="yd-card">
      <!-- 页签统计 -->
      <el-tabs v-model="activeType" @tab-change="load(1)">
        <el-tab-pane name="0">
          <template #label>全部 <el-badge :value="header.total" type="info" /></template>
        </el-tab-pane>
        <el-tab-pane name="1">
          <template #label>出售中 <el-badge :value="header.selling" type="success" /></template>
        </el-tab-pane>
        <el-tab-pane name="2">
          <template #label>已下架 <el-badge :value="header.offshelf" type="info" /></template>
        </el-tab-pane>
        <el-tab-pane name="4">
          <template #label>已售罄 <el-badge :value="header.soldout" type="danger" /></template>
        </el-tab-pane>
        <el-tab-pane name="5">
          <template #label>已配置发货 <el-badge :value="header.configured" type="success" /></template>
        </el-tab-pane>
        <el-tab-pane name="6">
          <template #label>未配置发货 <el-badge :value="header.unconfigured" type="warning" /></template>
        </el-tab-pane>
        <el-tab-pane name="7">
          <template #label>定时上架 <el-badge :value="header.scheduled" type="warning" /></template>
        </el-tab-pane>
      </el-tabs>

      <div class="yd-toolbar">
        <el-input v-model="query.store_name" placeholder="搜索商品标题" clearable style="width:240px" @keyup.enter="load(1)" />
        <el-select v-model="query.nick" placeholder="全部店铺" clearable style="width:170px" @change="load(1)">
          <el-option v-for="s in shops" :key="s.zhanghu" :label="s.name" :value="s.zhanghu" />
        </el-select>
        <el-button type="primary" :icon="Search" @click="load(1)">查询</el-button>
        <el-button :icon="Refresh" :loading="syncing" @click="syncNow">同步商品</el-button>
        <template v-if="selected.length">
          <el-divider direction="vertical" />
          <span class="tip">已选 {{ selected.length }} 项</span>
          <el-select v-model="batchSource" placeholder="批量标注来源" style="width:230px" @change="batchSetSource">
            <el-option v-for="(label, key) in sourceTypes" :key="key" :label="label" :value="key" />
          </el-select>
          <el-button :icon="Refresh" :loading="batchRepublishing" @click="batchRepublish">🔁 重发多图</el-button>
          <el-button :icon="Picture" :loading="inplaceImaging" @click="inplaceImage">🖼 原地换图</el-button>
        </template>
        <div class="grow"></div>
        <el-button type="primary" :icon="Plus" @click="$router.push('/product/edit')">新建发布</el-button>
      </div>

      <p class="tip">曝光/浏览/询单/订单/金额/转化率来自闲鱼官方数据罗盘（近1天口径）。「未采集」不等于 0。</p>
      <el-table :data="rows" v-loading="loading" stripe @row-click="showDetail" @selection-change="(s) => (selected = s)">
        <el-table-column type="selection" width="42" />
        <el-table-column label="商品" min-width="300">
          <template #default="{ row }">
            <div style="display:flex;gap:10px;align-items:center;cursor:pointer;">
              <el-image :src="row.picUrl" fit="cover" style="width:52px;height:52px;border-radius:8px;flex-shrink:0;" :preview-src-list="row.slider_image && row.slider_image.length ? row.slider_image : (row.picUrl ? [row.picUrl] : [])">
                <template #error><div style="width:52px;height:52px;border-radius:8px;background:#F0EFFA;display:grid;place-items:center;color:#B8BDD4;"><el-icon><Picture /></el-icon></div></template>
                <template #placeholder><div style="width:52px;height:52px;border-radius:8px;background:#F0EFFA;"></div></template>
              </el-image>
              <div style="min-width:0;">
                <div style="font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">{{ row.store_name }}</div>
                <div style="color:#9A9EB8;font-size:12px;margin-top:3px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;" :title="row.store_info">
                  {{ (row.store_info || '').slice(0, 40) }}{{ (row.store_info || '').length > 40 ? '…' : '' }}
                </div>
                <div style="color:#B8BDD4;font-size:11px;margin-top:2px;">
                  {{ row.dianpu.name }} · {{ fmtTime(row.created_at) }}
                </div>
              </div>
            </div>
          </template>
        </el-table-column>
        <el-table-column label="价格" width="130">
          <template #default="{ row }">
            <div style="color:#E8734A;font-weight:700;">¥{{ row.price }}</div>
            <div v-if="row.groupon_price != null" style="font-size:12px;color:#0FA36B;">免拼 ¥{{ row.groupon_price }}</div>
            <div v-if="row.publish_time" style="font-size:11px;color:#9A9EB8;margin-top:2px;" title="上架时间">🕐 {{ row.publish_time.slice(5, 16) }}</div>
          </template>
        </el-table-column>
        <el-table-column label="曝光" width="90" align="right">
          <template #default="{ row }"><span :title="metricTime(row.exposureCollectedAt)">{{ formatMetric(row.exposureNum) }}</span></template>
        </el-table-column>
        <el-table-column label="浏览" width="90" align="right">
          <template #default="{ row }"><span :title="metricTime(row.browseCollectedAt)">{{ formatMetric(row.browseCount) }}</span></template>
        </el-table-column>
        <el-table-column label="询单" width="80" align="right">
          <template #default="{ row }"><span :title="metricTime(row.compassCollectedAt)">{{ formatMetric(row.chatUv) }}</span></template>
        </el-table-column>
        <el-table-column label="订单" width="80" align="right">
          <template #default="{ row }"><span :title="orderTip(row)">{{ formatMetric(row.payOrdCnt) }}</span></template>
        </el-table-column>
        <el-table-column label="金额" width="90" align="right">
          <template #default="{ row }"><span :title="metricTime(row.compassCollectedAt)">{{ formatAmount(row.payAmt) }}</span></template>
        </el-table-column>
        <el-table-column label="转化率" width="90" align="right">
          <template #default="{ row }"><span :title="metricTime(row.compassCollectedAt)">{{ row.payUcvr || '—' }}</span></template>
        </el-table-column>
        <el-table-column label="库存" width="80">
          <template #default="{ row }">
            <span :style="row.quan <= 0 ? 'color:#F56C6C;font-weight:700' : ''">{{ row.quan }}</span>
          </template>
        </el-table-column>
        <el-table-column label="来源" width="110">
          <template #default="{ row }">
            <el-tag v-if="row.source_type && sourceTypes[row.source_type]"
              :type="sourceAllowed.includes(row.source_type) ? 'success' : 'danger'" size="small" effect="light">
              {{ sourceTypes[row.source_type].split('（')[0] }}
            </el-tag>
            <el-tooltip v-else content="未标注来源：上架提交/编辑重发布会被白名单拦截（点校本/现代整理本=版权红线）" placement="top">
              <el-tag type="danger" size="small" effect="plain">未标注</el-tag>
            </el-tooltip>
          </template>
        </el-table-column>
        <el-table-column label="发货配置" width="120">
          <template #default="{ row }">
            <el-tag v-if="row.executor === 'ydisks' && row.ydisks_rule" effect="dark" size="small" style="background:#0FA36B;border:none;">
              Ydisks 规则发货
            </el-tag>
            <el-tooltip v-else-if="row.executor === 'ydisks'" content="该商品在 Ydisks 侧无自动发货规则，订单来了两边引擎都不会发货：请到 xy 控制台补建规则，或在下方「更多」里接管由 yidian 发货" placement="top">
              <el-tag type="danger" effect="dark" size="small">⚠ 无人发货</el-tag>
            </el-tooltip>
            <el-tag v-else :type="row.has_config ? 'success' : 'warning'" effect="light" size="small">
              {{ row.has_config ? '已配置' : '未配置' }}
            </el-tag>
          </template>
        </el-table-column>
        <el-table-column label="状态" width="88">
          <template #default="{ row }">
            <el-tag v-if="row.itemStatus === 1 && row.quan > 0" type="success" size="small">出售中</el-tag>
            <el-tag v-else-if="row.itemStatus === 0" type="info" size="small">已下架</el-tag>
            <el-tag v-else type="danger" size="small">已售罄</el-tag>
          </template>
        </el-table-column>
        <el-table-column label="操作" width="270" fixed="right">
          <template #default="{ row }">
            <template v-if="!isReal(row)">
              <el-button link type="primary" size="small" @click="openDelivery(row)">发货配置</el-button>
              <el-button link type="primary" size="small" @click="$router.push('/product/edit?id=' + row.goods_id)">编辑</el-button>
              <el-dropdown trigger="click" @command="(cmd) => onMore(cmd, row)" style="margin-left:8px;">
                <el-button link type="primary" size="small">更多<el-icon><ArrowDown /></el-icon></el-button>
                <template #dropdown>
                  <el-dropdown-menu>
                    <el-dropdown-item command="groupon">设置免拼价</el-dropdown-item>
                    <el-dropdown-item command="polishing">擦亮</el-dropdown-item>
                    <el-dropdown-item v-if="row.itemStatus === 1" command="off">下架</el-dropdown-item>
                    <el-dropdown-item v-else command="on">上架</el-dropdown-item>
                    <el-dropdown-item command="editreal">改价/库存（原地同步闲鱼）</el-dropdown-item>
                    <el-dropdown-item command="delete" divided style="color:#F56C6C;">删除</el-dropdown-item>
                  </el-dropdown-menu>
                </template>
              </el-dropdown>
            </template>
            <template v-else>
              <!-- 真实闲鱼商品：Mode B 操作集 -->
              <el-button link type="primary" size="small" @click="openDelivery(row)">发货配置</el-button>
              <el-button link type="primary" size="small" @click="openRepublish(row)">编辑重发布</el-button>
              <el-dropdown trigger="click" @command="(cmd) => onRealMore(cmd, row)" style="margin-left:8px;">
                <el-button link type="primary" size="small">更多<el-icon><ArrowDown /></el-icon></el-button>
                <template #dropdown>
                  <el-dropdown-menu>
                    <el-dropdown-item v-if="row.executor !== 'yidian'" command="takeover">接管发货（yidian 引擎）</el-dropdown-item>
                    <el-dropdown-item v-else command="release">交还 Ydisks 规则发货</el-dropdown-item>
                    <el-dropdown-item command="realDelete" divided style="color:#F56C6C;">删除（引擎本地+档案）</el-dropdown-item>
                  </el-dropdown-menu>
                </template>
              </el-dropdown>
            </template>
          </template>
        </el-table-column>
      </el-table>

      <div class="yd-pager">
        <el-pagination background layout="total, prev, pager, next" :total="count" :page-size="query.limit" v-model:current-page="query.page" @current-change="load()" />
      </div>
    </div>

    <!-- 免拼价弹窗 -->
    <el-dialog v-model="grouponVisible" title="设置免拼 / 小刀价" width="420px">
      <el-alert type="info" :closable="false" style="margin-bottom:14px;"
        title="买家议价 ≤ 该价格时自动接受并立即发货；留空表示取消免拼。" />
      <el-input-number v-model="grouponPrice" :min="0" :precision="1" :step="0.5" style="width:100%" placeholder="如 0.5" />
      <template #footer>
        <el-button @click="grouponVisible = false">取消</el-button>
        <el-button type="primary" :loading="grouponSaving" @click="saveGroupon">保存</el-button>
      </template>
    </el-dialog>

    <!-- 原地改价/库存弹窗（真实同步闲鱼） -->
    <el-dialog v-model="editRealVisible" title="改价 / 改库存（原地同步闲鱼）" width="440px">
      <el-alert type="info" :closable="false" style="margin-bottom:14px;"
        title="直接修改当前闲鱼在售商品的现价与库存，不重发新链接。价格按现价自校准，不会误伤其他字段。需要 mtop 已登录。" />
      <div style="margin-bottom:12px;">
        <div style="font-size:12px;color:#9A9EB8;margin-bottom:4px;">价格（元）</div>
        <el-input-number v-model="editRealForm.price" :min="0.01" :precision="2" :step="1" style="width:100%" />
      </div>
      <div>
        <div style="font-size:12px;color:#9A9EB8;margin-bottom:4px;">库存（0 = 售罄式下架）</div>
        <el-input-number v-model="editRealForm.quantity" :min="0" :max="99999" :step="1" style="width:100%" />
      </div>
      <template #footer>
        <el-button @click="editRealVisible = false">取消</el-button>
        <el-button type="primary" :loading="editRealSaving" @click="saveEditReal">同步到闲鱼</el-button>
      </template>
    </el-dialog>

    <!-- 真实商品编辑重发布弹窗（Mode B） -->
    <el-dialog v-model="republishVisible" title="编辑重发布（真实闲鱼商品）" width="560px">
      <el-alert type="warning" :closable="false" style="margin-bottom:14px;"
        title="闲鱼无原地编辑接口——重发布会以新参数上架一个新商品，旧商品仍在闲鱼在售（请稍后到闲鱼 App 删除）。" />
      <el-form label-width="90px">
        <el-form-item label="标题">
          <el-input v-model="republishForm.title" maxlength="30" show-word-limit />
        </el-form-item>
        <el-form-item label="价格(元)">
          <el-input-number v-model="republishForm.price" :min="0.01" :precision="2" />
        </el-form-item>
        <el-form-item label="描述">
          <el-input v-model="republishForm.description" type="textarea" :rows="5" />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="republishVisible = false">取消</el-button>
        <el-button type="primary" :loading="republishing" @click="doRepublish">确认重发布</el-button>
      </template>
    </el-dialog>

    <!-- 商品详情抽屉 -->
    <el-drawer v-model="detailVisible" title="商品详情" size="600px">
      <div v-if="detailRow" v-loading="detailLoading">
        <div style="display:flex;gap:14px;margin-bottom:16px;">
          <el-image :src="detailRow.picUrl" fit="cover" style="width:100px;height:100px;border-radius:10px;flex-shrink:0;" :preview-src-list="detailRow.slider_image" />
          <div style="min-width:0;">
            <div style="font-weight:700;font-size:15px;">{{ detailRow.store_name }}</div>
            <div style="color:#E8734A;font-weight:700;font-size:20px;margin-top:4px;">¥{{ detailRow.price }}</div>
            <div v-if="detailRow.groupon_price != null" style="font-size:12px;color:#0FA36B;">免拼价 ¥{{ detailRow.groupon_price }}</div>
            <div style="color:#9A9EB8;font-size:12px;margin-top:4px;">ID: {{ detailRow.goods_id }} · {{ detailRow.dianpu?.name }}</div>
          </div>
        </div>

        <el-descriptions :column="2" border size="small">
          <el-descriptions-item label="状态">
            <el-tag :type="detailRow.itemStatus === 1 ? 'success' : 'info'" size="small">{{ detailRow.itemStatus === 1 ? '在售' : '下架' }}</el-tag>
          </el-descriptions-item>
          <el-descriptions-item label="库存">{{ detailRow.quan }}</el-descriptions-item>
          <el-descriptions-item label="虚拟商品">{{ detailRow.is_virtual ? '是' : '否' }}</el-descriptions-item>
          <el-descriptions-item label="运费">¥{{ detailRow.freight || 0 }}</el-descriptions-item>
          <el-descriptions-item label="曝光"><span :title="metricTime(detailRow.exposureCollectedAt)">{{ formatMetric(detailRow.exposureNum) }}</span></el-descriptions-item>
          <el-descriptions-item label="浏览"><span :title="metricTime(detailRow.browseCollectedAt)">{{ formatMetric(detailRow.browseCount) }}</span></el-descriptions-item>
          <el-descriptions-item label="询单人数"><span :title="metricTime(detailRow.compassCollectedAt)">{{ formatMetric(detailRow.chatUv) }}</span></el-descriptions-item>
          <el-descriptions-item label="支付人数"><span :title="metricTime(detailRow.compassCollectedAt)">{{ formatMetric(detailRow.payByrCnt) }}</span></el-descriptions-item>
          <el-descriptions-item label="支付订单"><span :title="metricTime(detailRow.compassCollectedAt)">{{ formatMetric(detailRow.payOrdCnt) }}</span></el-descriptions-item>
          <el-descriptions-item label="支付金额"><span :title="metricTime(detailRow.compassCollectedAt)">{{ formatAmount(detailRow.payAmt) }}</span></el-descriptions-item>
          <el-descriptions-item label="浏览转化率"><span :title="metricTime(detailRow.compassCollectedAt)">{{ detailRow.payUcvr || '—' }}</span></el-descriptions-item>
          <el-descriptions-item label="发起退款"><span :title="metricTime(detailRow.compassCollectedAt)">{{ detailRow.rfdOrdCnt != null ? detailRow.rfdOrdCnt + ' 单' : '—' }}{{ detailRow.rfdAmt != null ? ' / ¥' + detailRow.rfdAmt : '' }}</span></el-descriptions-item>
          <el-descriptions-item label="上架天数"><span :title="metricTime(detailRow.compassCollectedAt)">{{ detailRow.daysOnShelf != null ? detailRow.daysOnShelf + ' 天' : '—' }}</span></el-descriptions-item>
          <el-descriptions-item label="平台类目"><span :title="metricTime(detailRow.compassCollectedAt)">{{ detailRow.chnlCate || '—' }}</span></el-descriptions-item>
          <el-descriptions-item label="发货配置">
            <el-tag v-if="detailRow.ydisks_rule" type="success" size="small">Ydisks 规则</el-tag>
            <el-tag v-else-if="detailRow.executor === 'yidian'" type="warning" size="small">yidian 引擎</el-tag>
            <el-tag v-else type="danger" size="small">无</el-tag>
          </el-descriptions-item>
          <el-descriptions-item label="自动擦亮">{{ detailRow.polishing_open ? '✅ ' + detailRow.polishing_time : '❌' }}</el-descriptions-item>
          <el-descriptions-item label="定时发布">{{ detailRow.dsfabu_open ? '✅ ' + detailRow.dsfabu_time : '❌' }}</el-descriptions-item>
        </el-descriptions>

        <div v-if="detailRow.store_info" style="margin-top:16px;">
          <div style="font-weight:600;margin-bottom:8px;">商品简介</div>
          <pre style="white-space:pre-wrap;background:#F7F7FD;border-radius:10px;padding:14px;font-size:13px;line-height:1.8;margin:0;max-height:300px;overflow-y:auto;">{{ detailRow.store_info }}</pre>
        </div>

        <div v-if="detailDelivery" style="margin-top:16px;">
          <div style="font-weight:600;margin-bottom:8px;">发货内容</div>
          <pre style="white-space:pre-wrap;background:#F0FAF5;border-radius:10px;padding:14px;font-size:13px;line-height:1.8;margin:0;max-height:200px;overflow-y:auto;">{{ detailDelivery }}</pre>
        </div>
      </div>
    </el-drawer>

    <DeliveryDrawer ref="deliveryRef" @saved="refresh" />
  </div>
</template>

<script setup>
import { reactive, ref, onMounted } from 'vue';
import { Search, Plus, Refresh, Picture } from '@element-plus/icons-vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import http from '../../api';
import DeliveryDrawer from './DeliveryDrawer.vue';

const activeType = ref('0');
const query = reactive({ page: 1, limit: 10, type: 0, store_name: '', nick: '' });
const rows = ref([]);
const count = ref(0);
const header = ref({ total: 0 });
const shops = ref([]);
const loading = ref(false);
const formatMetric = (value) => Number.isSafeInteger(value) && value >= 0 ? value.toLocaleString('zh-CN') : '未采集';
const metricTime = (value) => value ? `最近采集：${fmtTime(value)}` : '尚未采集';
const formatAmount = (value) => (typeof value === 'number' && Number.isFinite(value) && value >= 0) ? `¥${value.toFixed(2)}` : '未采集';
const orderTip = (row) => {
  const base = metricTime(row.compassCollectedAt);
  const parts = [];
  if (row.rfdOrdCnt != null) parts.push(`退款 ${row.rfdOrdCnt} 单${row.rfdAmt != null ? ` / ¥${row.rfdAmt}` : ''}`);
  if (row.daysOnShelf != null) parts.push(`上架 ${row.daysOnShelf} 天`);
  if (row.chnlCate) parts.push(row.chnlCate);
  return parts.length ? `${base}\n${parts.join('｜')}` : base;
};

// P0.4 来源标注（白名单外/未标注在发布与重发布时被拦截）
const selected = ref([]);
const batchSource = ref('');
const sourceTypes = ref({});
const sourceAllowed = ref([]);
(async () => {
  const d = await http.get('/compliance/source_types').catch(() => null);
  if (d) { sourceTypes.value = d.types || {}; sourceAllowed.value = d.allowed || []; }
})();
async function batchSetSource(v) {
  if (!v || !selected.value.length) return;
  const ids = selected.value.map((r) => r.goods_id);
  try {
    await ElMessageBox.confirm(
      `将 ${ids.length} 个商品标注为「${sourceTypes.value[v] || v}」？${['collated', 'modern_reprint', 'database'].includes(v) ? '该来源属版权风险类，之后无法上架/重发布。' : ''}`,
      '批量标注库存来源',
      { confirmButtonText: '标注', cancelButtonText: '取消', type: 'info' },
    );
  } catch { batchSource.value = ''; return; }
  try {
    const r = await http.post('/product/product/source', { goods_ids: ids, source_type: v });
    ElMessage.success(`已标注 ${r.affected || ids.length} 个商品`);
    load(); loadHeader();
  } catch (e) {
    ElMessage.error('标注失败：' + String(e?.message || e).slice(0, 100));
  } finally { batchSource.value = ''; }
}

// 批量重发布（多图升级）: 旧品售罄下架→网盘重提 PDF 商品图→重发新 listing（带新规则）
const batchRepublishing = ref(false);
async function batchRepublish() {
  const rows = selected.value.filter((r) => r.goods_id && String(r.goods_id).match(/^\d{6,}$/));
  if (!rows.length) {
    ElMessage.warning('所选商品没有真实闲鱼 item（本地演示/草稿无法重发布）');
    return;
  }
  const ids = rows.map((r) => r.goods_id);
  try {
    await ElMessageBox.confirm(
      `将 ${ids.length} 个商品批量重发布（多图升级）：\n\n` +
      '① 旧品在闲鱼先「售罄式下架」（买家无法购买，防双在售）\n' +
      '② 自动从网盘源重提 PDF 商品图（替换旧单图）\n' +
      '③ 以原内容重发新 listing（自动发货规则自动重建）\n\n' +
      '按风控节奏排队执行（当前约 30-45 分钟/件、只在发布窗口内发、受日限约束）——297 件全量约需 12 天跑完。进度看 xy 控制台「任务」。',
      '批量重发布（多图升级）',
      { confirmButtonText: '开始重发', cancelButtonText: '取消', type: 'warning' },
    );
  } catch { return; }
  batchRepublishing.value = true;
  try {
    const r = await http.post('/ydisks/republish_batch', { goods_ids: ids });
    const parts = [`已排队 ${r.queued || ids.length} 件`];
    if (r.skipped?.length) parts.push(`${r.skipped.length} 件被来源门禁拦下`);
    ElMessage.success(parts.join('，') + '——进度请看 xy 控制台「任务」面板');
  } catch (e) {
    ElMessage.error('批量重发失败：' + String(e?.message || e).slice(0, 160));
  } finally { batchRepublishing.value = false; }
}

// 原地换图: 不重发新链接, 上传新图到闲鱼 CDN 后 mtop edit 原地替换 —— 保 item_id/销量/想要/上架天数
const inplaceImaging = ref(false);
async function inplaceImage() {
  const rows = selected.value.filter((r) => r.goods_id && String(r.goods_id).match(/^\d{6,}$/));
  if (!rows.length) {
    ElMessage.warning('所选商品没有真实闲鱼 item（本地演示/草稿无法换图）');
    return;
  }
  const ids = rows.map((r) => r.goods_id);
  try {
    await ElMessageBox.confirm(
      `将 ${ids.length} 个商品「原地换图」：\n\n` +
      '· 不下架、不重发新链接 —— item_id / 销量 / 想要 / 上架天数全部保留\n' +
      '· 自动从网盘源重提 PDF 商品图 → 上传闲鱼 → 原地替换旧图\n' +
      '· 需要 mtop 扫码会话（失效会自动暂停）\n\n' +
      '约 10-15 分钟/件排队执行（只在发布窗口内换）。进度看 xy 控制台「任务」。',
      '原地换图（保链接保销量）',
      { confirmButtonText: '开始换图', cancelButtonText: '取消', type: 'info' },
    );
  } catch { return; }
  inplaceImaging.value = true;
  try {
    const r = await http.post('/ydisks/republish_batch', { goods_ids: ids, in_place: true });
    const parts = [`已排队 ${r.queued || ids.length} 件`];
    if (r.skipped?.length) parts.push(`${r.skipped.length} 件被来源门禁拦下`);
    ElMessage.success(parts.join('，') + '——进度请看 xy 控制台「任务」面板');
  } catch (e) {
    ElMessage.error('原地换图排队失败：' + String(e?.message || e).slice(0, 160));
  } finally { inplaceImaging.value = false; }
}

// 商品详情抽屉
const detailVisible = ref(false);
const detailRow = ref(null);
const detailLoading = ref(false);
const detailDelivery = ref('');
const fmtTime = (t) => (t ? new Date(t).toLocaleDateString('zh-CN') : '—');
async function showDetail(row, _col, event) {
  // 点了按钮/下拉/链接不弹详情（让按钮自己的动作执行）
  if (event?.target?.closest('button') || event?.target?.closest('.el-dropdown')
    || event?.target?.closest('.el-button') || event?.target?.closest('a')
    || event?.target?.closest('.el-image') || event?.target?.closest('.el-checkbox')) {
    return;
  }
  detailRow.value = row;
  detailVisible.value = true;
  detailLoading.value = true;
  detailDelivery.value = '';
  try {
    const d = await http.get('/product/product/' + row.goods_id);
    const dc = d?.delivery_config || {};
    detailDelivery.value = dc.wp_txt || dc.wpTxt || '';
  } catch { /* ignore */ } finally { detailLoading.value = false; }
}

const grouponVisible = ref(false);
const grouponSaving = ref(false);
const grouponPrice = ref(null);
const editRealVisible = ref(false);
const editRealSaving = ref(false);
const editRealForm = reactive({ price: null, quantity: null });
let editRealGoods = null;
let grouponGoods = null;
const deliveryRef = ref();

async function load(page) {
  if (page) query.page = page;
  query.type = activeType.value;
  loading.value = true;
  try {
    const d = await http.get('/product/product', { params: query });
    rows.value = d.list;
    count.value = d.count;
  } finally { loading.value = false; }
}

const syncing = ref(false);
async function syncNow() {
  syncing.value = true;
  try {
    const d = await http.post('/ydisks/sync_now?kind=items', null, { timeout: 300000 });
    const n = ((d || {}).items || {}).synced || 0;
    ElMessage.success('同步完成：' + n + ' 个商品');
    loadHeader();
    load();
  } catch (e) {
    ElMessage.error('同步失败：' + String(e?.message || e).slice(0, 80));
  } finally { syncing.value = false; }
}

async function refresh() {
  await Promise.all([load(), loadHeader()]);
}

async function loadHeader() {
  header.value = await http.get('/product/product/type_header', {
    params: { store_name: query.store_name },
  });
}

function openDelivery(row) {
  deliveryRef.value.open(row.goods_id, row.store_name);
}

async function onMore(cmd, row) {
  if (cmd === 'groupon') {
    grouponGoods = row;
    grouponPrice.value = row.groupon_price;
    grouponVisible.value = true;
  } else if (cmd === 'polishing') {
    await http.post(`/product/product/polishing/${row.goods_id}`);
    ElMessage.success('已擦亮置顶（真实）');
  } else if (cmd === 'off') {
    const r = await http.post(`/product/product/off_shelf/${row.goods_id}`);
    ElMessage.success(r?.note || '已在闲鱼售罄下架（买家无法购买，可随时恢复）');
    refresh();
  } else if (cmd === 'on') {
    const r = await http.post(`/product/product/on_shelf/${row.goods_id}`);
    ElMessage.success(r?.note || '已在闲鱼恢复可购');
    refresh();
  } else if (cmd === 'editreal') {
    editRealGoods = row;
    editRealForm.price = row.price;
    editRealForm.quantity = row.quan;
    editRealVisible.value = true;
  } else if (cmd === 'delete') {
    await ElMessageBox.confirm(`确定删除「${row.store_name}」？发货配置将一并删除`, '删除商品', { type: 'warning' });
    await http.delete(`/product/product/delete/${row.goods_id}/delete`);
    ElMessage.success('已删除'); refresh();
  }
}

async function saveEditReal() {
  editRealSaving.value = true;
  try {
    const r = await http.post('/product/product/real_edit', {
      goods_id: editRealGoods.goods_id,
      price: editRealForm.price,
      quantity: editRealForm.quantity,
    });
    ElMessage.success(`已真实修改：库存→${r.quantity ?? '不变'} 价格→¥${r.price ?? '不变'}（改了 ${r.price_fields || 0} 个价格字段）`);
    editRealVisible.value = false;
    refresh();
  } finally {
    editRealSaving.value = false;
  }
}

async function saveGroupon() {
  grouponSaving.value = true;
  try {
    await http.put(`/product/product/set_groupon/${grouponGoods.goods_id}/${encodeURIComponent(grouponGoods.nick_id)}`, null, {
      params: grouponPrice.value == null ? {} : { price: grouponPrice.value },
    });
    ElMessage.success('免拼价已保存');
    grouponVisible.value = false;
    refresh();
  } finally {
    grouponSaving.value = false;
  }
}

/* ============ 真实商品（Mode B）操作 ============ */
const isReal = (row) => /^[0-9]{8,}$/.test(row.goods_id);

const republishVisible = ref(false);
const republishing = ref(false);
const republishForm = reactive({ goods_id: '', title: '', price: 0, description: '' });

function openRepublish(row) {
  Object.assign(republishForm, {
    goods_id: row.goods_id, title: row.store_name, price: row.price, description: '',
  });
  republishVisible.value = true;
}

async function doRepublish() {
  republishing.value = true;
  try {
    const patch = {};
    if (republishForm.title) patch.title = republishForm.title;
    if (republishForm.price > 0) patch.price = republishForm.price;
    if (republishForm.description) patch.description = republishForm.description;
    const r = await http.post('/ydisks/republish', { goods_id: republishForm.goods_id, patch }, { timeout: 200000 });
    ElMessage.success(`重发布成功，新商品ID ${String(r.item_id).slice(-6)}；旧品请到闲鱼 App 删除`);
    republishVisible.value = false;
    refresh();
  } finally { republishing.value = false; }
}

async function onRealMore(cmd, row) {
  if (cmd === 'takeover') {
    await ElMessageBox.confirm(
      `接管「${row.store_name}」？将删除该商品的 Ydisks 自动发货规则（防双发），此后由 yidian 引擎按黑名单/限购/卡卷/网盘模板真实发货。首次建议保持演练模式观察日志。`,
      '接管发货', { type: 'warning' },
    );
    const r = await http.post('/ydisks/takeover', { goods_ids: [row.goods_id] });
    ElMessage.success(`接管成功（移除规则 ${r[0]?.removed_rules ?? 0} 条）`);
    refresh();
  } else if (cmd === 'release') {
    await ElMessageBox.confirm('交还 Ydisks 规则发货？将用当前发货配置新建卡+规则。', '交还', { type: 'info' });
    const r = await http.post('/ydisks/release', { goods_ids: [row.goods_id] });
    if (r[0]?.ok) ElMessage.success('已交还 Ydisks 规则发货');
    else ElMessage.error('交还失败：' + (r[0]?.reason || '未知'));
    refresh();
  } else if (cmd === 'realDelete') {
    // 2026-11 实测：闲鱼 mtop 网关无删除 API（候选名全 NOT_FOUNDED，Ydisks 引擎亦无此能力），
    // 统一走 引擎本地+档案 删除；平台侧需闲鱼 App 手动删
    await ElMessageBox.confirm(
      `删除「${row.store_name}」？将删除 Ydisks 引擎本地记录与本地档案（含发货配置）。⚠ 闲鱼平台无删除接口，在售商品请稍后到闲鱼 App 手动删除。`,
      '删除真实商品（本地+档案）', { type: 'warning', confirmButtonText: '确认删除' },
    );
    const r = await http.post('/ydisks/delete_item_real', { goods_id: row.goods_id });
    ElMessage.success(r.engine_deleted ? '已删除引擎本地+档案（平台侧请到闲鱼 App 手动删）' : '本地档案已删（引擎侧失败，见日志）');
    refresh();
  }
}

onMounted(async () => {
  shops.value = await http.get('/home/getdianpu');
  await refresh();
});
</script>
