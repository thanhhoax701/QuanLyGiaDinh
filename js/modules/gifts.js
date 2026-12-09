import { $, dateKey, escapeHTML, money } from './data.js';

const listIncome = list => (list?.entries || []).filter(entry => entry.type === 'income').reduce((total, entry) => total + Number(entry.amount || 0), 0);
const listExpense = list => (list?.products || []).reduce((total, product) => total + Number(product.quantity || 0) * Number(product.unitPrice || 0), 0);

function renderActions(type, id, ready) {
  const key = escapeHTML(id);
  const duplicate = type === 'product'
    ? `<button class="icon-btn" type="button" aria-label="Nhân bản sản phẩm" title="Nhân bản sản phẩm" data-gift-product-duplicate="${key}"${ready ? '' : ' disabled'}>⧉</button>`
    : type === 'entry'
      ? `<button class="icon-btn" type="button" aria-label="Nhân bản khoản Thu" title="Nhân bản khoản Thu" data-gift-entry-duplicate="${key}"${ready ? '' : ' disabled'}>⧉</button>`
      : '';
  return `<div class="actions"><button class="icon-btn" type="button" aria-label="Sửa" title="Sửa" data-gift-${type}-edit="${key}"${ready ? '' : ' disabled'}>✎</button>${duplicate}<button class="icon-btn delete" type="button" aria-label="Xóa" title="Xóa" data-gift-${type}-delete="${key}"${ready ? '' : ' disabled'}>⌫</button></div>`;
}

export function renderGiftLists(list, ready) {
  const entries = Array.isArray(list?.entries) ? list.entries : [];
  const products = Array.isArray(list?.products) ? list.products : [];
  const totalIncome = listIncome(list);
  const totalExpense = listExpense(list);
  const totalBalance = totalIncome - totalExpense;
  $('giftTotalIncome').textContent = money(totalIncome);
  $('giftTotalExpense').textContent = money(totalExpense);
  $('giftTotalBalance').textContent = money(totalBalance);
  $('giftTotalBalanceStatus').textContent = totalBalance < 0 ? 'Đang âm' : 'Dư';
  $('giftTotalBalanceStatus').className = `gift-balance-state${totalBalance < 0 ? ' negative' : ''}`;
  $('giftAddIncome').disabled = !ready || !list;
  $('giftAddProduct').disabled = !ready || !list;
  $('giftDrawPlan').disabled = !ready || !list;
  const drawing = list?.drawing;
  const hasSavedDrawing = drawing && (
    (Array.isArray(drawing.strokes) && drawing.strokes.length)
    || (Array.isArray(drawing.markers) && drawing.markers.length)
    || (typeof drawing.notes === 'string' && drawing.notes.trim())
    || (typeof drawing.title === 'string' && drawing.title.trim())
  );
  $('giftDrawPlan').textContent = hasSavedDrawing ? '✎ Sửa sơ đồ' : '✎ Vẽ sơ đồ';
  $('giftEntryCount').textContent = `${entries.length} khoản`;
  $('giftProductCount').textContent = `${products.length} sản phẩm`;
  if (!list) {
    $('giftEntryRows').innerHTML = '<tr><td class="empty" colspan="5">Chưa có khoản Thu nào.</td></tr>';
    $('giftProductRows').innerHTML = '<tr><td class="empty" colspan="5">Chưa có sản phẩm nào.</td></tr>';
    return;
  }

  $('giftEntryRows').innerHTML = entries.length
    ? entries.slice().sort((a, b) => String(b.date).localeCompare(String(a.date))).map(entry => {
      const income = entry.type === 'income';
      const entryActions = income ? renderActions('entry', entry.id, ready) : '';
      const amount = `${income ? '+' : '−'}${money(entry.amount)}`;
      return `<tr>
        <td><span class="gift-mobile-label">Ngày</span>${escapeHTML(String(entry.date || '').split('-').reverse().join('/'))}</td>
        <td><span class="gift-mobile-label">Nội dung</span>${escapeHTML(entry.title)}</td>
        <td><span class="gift-mobile-label">Loại</span><span class="gift-type-tag ${income ? 'income' : 'expense'}">${income ? 'Thu' : 'Chi'}</span></td>
        <td class="amount ${income ? 'green' : 'red'}"><span class="gift-mobile-label">Số tiền</span>${amount}</td>
        <td>${income ? '<span class="gift-mobile-label">Thao tác</span>' : ''}${entryActions}</td>
      </tr>`;
    }).join('')
    : '<tr><td class="empty" colspan="5">Chưa có khoản thu chi nào.</td></tr>';
  $('giftProductRows').innerHTML = products.length
    ? products.map(product => {
      const subtotal = money(Number(product.quantity) * Number(product.unitPrice));
      const actions = renderActions('product', product.id, ready);
      return `<tr>
        <td><span class="gift-mobile-label">Sản phẩm</span><strong>${escapeHTML(product.name)}</strong></td>
        <td><span class="gift-mobile-label">Số lượng</span>${escapeHTML(product.quantity)} ${escapeHTML(product.unit || 'món')}</td>
        <td><span class="gift-mobile-label">Đơn giá</span>${money(product.unitPrice)}</td>
        <td><span class="gift-mobile-label">Tạm tính</span>${subtotal}</td>
        <td><span class="gift-mobile-label">Thao tác</span>${actions}</td>
      </tr>`;
    }).join('')
    : '<tr><td class="empty" colspan="5">Chưa có sản phẩm nào.</td></tr>';
}

export function openGiftForm(type, record) {
  const form = $('giftModalForm');
  const today = dateKey(new Date());
  if (type === 'entry') {
    $('giftModalTitle').textContent = record?.id ? 'Sửa khoản Thu' : 'Thêm khoản Thu';
    form.innerHTML = `<input type="hidden" name="formType" value="entry"><input type="hidden" name="id" value="${escapeHTML(record?.id || '')}"><input type="hidden" name="type" value="income">
      <div class="gift-form-grid">
        <div class="field"><label for="giftEntryDate">Ngày *</label><input id="giftEntryDate" name="date" type="date" required value="${escapeHTML(record?.date || today)}"></div>
        <div class="field gift-form-wide"><label for="giftEntryTitle">Nội dung *</label><input id="giftEntryTitle" name="title" maxlength="120" required value="${escapeHTML(record?.title || '')}" placeholder="Ví dụ: Góp quỹ, mua bánh kẹo"></div>
        <div class="field gift-form-wide"><label for="giftEntryAmount">Số tiền (VNĐ) *</label><input id="giftEntryAmount" name="amount" type="number" min="1" step="1" required value="${escapeHTML(record?.amount || '')}"></div>
      </div>
      <div class="modal-actions"><button class="btn secondary" type="button" data-gift-modal-close>Hủy</button><button class="btn" type="submit">Lưu khoản Thu</button></div>`;
  } else {
    $('giftModalTitle').textContent = record ? 'Sửa sản phẩm' : 'Thêm sản phẩm gói quà';
    form.innerHTML = `<input type="hidden" name="formType" value="product"><input type="hidden" name="id" value="${escapeHTML(record?.id || '')}">
      <div class="gift-form-grid">
        <div class="field gift-form-wide"><label for="giftProductName">Tên sản phẩm *</label><input id="giftProductName" name="name" maxlength="100" required value="${escapeHTML(record?.name || '')}" placeholder="Ví dụ: Bánh, trà, hạt dinh dưỡng"></div>
        <div class="field"><label for="giftProductQuantity">Số lượng *</label><input id="giftProductQuantity" name="quantity" type="number" min="0.01" step="0.01" required value="${escapeHTML(record?.quantity ?? 1)}"></div>
        <div class="field"><label for="giftProductUnit">Đơn vị</label><input id="giftProductUnit" name="unit" maxlength="24" value="${escapeHTML(record?.unit || 'món')}" placeholder="hộp, chai, kg..."></div>
        <div class="field gift-form-wide"><label for="giftProductPrice">Đơn giá (VNĐ)</label><input id="giftProductPrice" name="unitPrice" type="number" min="0" step="1" value="${escapeHTML(record?.unitPrice ?? 0)}"></div>
      </div>
      <div class="modal-actions"><button class="btn secondary" type="button" data-gift-modal-close>Hủy</button><button class="btn" type="submit">Lưu sản phẩm</button></div>`;
  }
  $('giftModalBackdrop').classList.add('show');
  form.querySelector('input:not([type="hidden"]), select')?.focus();
}

export function closeGiftForm() {
  $('giftModalBackdrop').classList.remove('show');
  $('giftModalForm').reset();
}
