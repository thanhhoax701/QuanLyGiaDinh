import { $, dateKey, escapeHTML, money } from './data.js';

const basketIncome = basket => (basket.entries || []).filter(entry => entry.type === 'income').reduce((total, entry) => total + Number(entry.amount || 0), 0);
const basketExpense = basket => (basket.entries || []).filter(entry => entry.type === 'expense').reduce((total, entry) => total + Number(entry.amount || 0), 0);
const productTotal = basket => (basket.products || []).reduce((total, product) => total + Number(product.quantity || 0) * Number(product.unitPrice || 0), 0);

export function getGiftReportSurplusCredited(baskets) {
  const importedAmount = baskets.reduce((total, basket) => total + basket.entries
    .filter(entry => entry.source === 'monthly-report-surplus')
    .reduce((sum, entry) => sum + Number(entry.amount || 0), 0), 0);
  return Math.max(
    importedAmount,
    ...baskets.map(basket => Math.max(Number(basket.reportSurplusCredited) || 0, 0)),
    0
  );
}

function renderActions(type, id, ready) {
  const key = escapeHTML(id);
  const duplicate = type === 'product'
    ? `<button class="icon-btn" type="button" aria-label="Nhân bản sản phẩm" title="Nhân bản sản phẩm" data-gift-product-duplicate="${key}"${ready ? '' : ' disabled'}>⧉</button>`
    : '';
  return `<div class="actions"><button class="icon-btn" type="button" aria-label="Sửa" title="Sửa" data-gift-${type}-edit="${key}"${ready ? '' : ' disabled'}>✎</button>${duplicate}<button class="icon-btn delete" type="button" aria-label="Xóa" title="Xóa" data-gift-${type}-delete="${key}"${ready ? '' : ' disabled'}>⌫</button></div>`;
}

export function renderGiftBaskets(baskets, selectedId, ready, reportNetBalance = 0) {
  const totalIncome = baskets.reduce((total, basket) => total + basketIncome(basket), 0);
  const totalExpense = baskets.reduce((total, basket) => total + basketExpense(basket), 0);
  const totalProducts = baskets.reduce((total, basket) => total + productTotal(basket), 0);
  const totalBalance = totalIncome - totalExpense;
  $('giftTotalIncome').textContent = money(totalIncome);
  $('giftTotalExpense').textContent = money(totalExpense);
  $('giftTotalProducts').textContent = money(totalProducts);
  $('giftTotalBalance').textContent = money(totalBalance);
  $('giftTotalBalanceStatus').textContent = totalBalance < 0 ? 'Đang âm' : 'Dư';
  $('giftTotalBalanceStatus').className = `gift-balance-state${totalBalance < 0 ? ' negative' : ''}`;
  $('giftAddBasket').disabled = !ready;

  const selected = baskets.find(basket => basket.id === selectedId);
  $('giftBasketCards').innerHTML = baskets.length
    ? baskets.map((basket, index) => {
      const isSelected = basket.id === selectedId;
      const income = basketIncome(basket);
      const expense = basketExpense(basket);
      const balance = income - expense;
      return `<article class="gift-basket-card${isSelected ? ' selected' : ''}">
        <button class="gift-basket-select" type="button" data-gift-basket-select="${escapeHTML(basket.id)}" aria-pressed="${isSelected}">
          <span class="gift-basket-number">Giỏ ${index + 1}</span>
          <strong>${escapeHTML(basket.name)}</strong>
          <span class="gift-basket-balance">${money(balance)}</span>
          <span class="gift-balance-state${balance < 0 ? ' negative' : ''}">${balance < 0 ? 'Đang âm' : 'Dư'}</span>
          <span class="gift-basket-meta">Thu ${money(income)} · Chi ${money(expense)}</span>
          <span class="gift-basket-product-total">Tổng giá quà <strong>${money(productTotal(basket))}</strong></span>
        </button>
        <div class="gift-basket-actions">
          <button class="icon-btn" type="button" aria-label="Sửa tên giỏ" title="Sửa tên giỏ" data-gift-basket-edit="${escapeHTML(basket.id)}"${ready ? '' : ' disabled'}>✎</button>
          <button class="icon-btn" type="button" aria-label="Nhân bản giỏ" title="Nhân bản giỏ" data-gift-basket-duplicate="${escapeHTML(basket.id)}"${ready ? '' : ' disabled'}>⧉</button>
          <button class="icon-btn delete" type="button" aria-label="Xóa giỏ" title="Xóa giỏ" data-gift-basket-delete="${escapeHTML(basket.id)}"${ready ? '' : ' disabled'}>⌫</button>
        </div>
      </article>`;
    }).join('')
    : '<p class="empty gift-empty">Chưa có giỏ quà. Hãy thêm giỏ đầu tiên.</p>';

  $('giftBasketDetail').hidden = !selected;
  for (const id of ['giftAddIncome', 'giftAddExpense', 'giftAddProduct']) $(id).disabled = !ready || !selected;
  const reportSurplusButton = $('giftImportReportSurplus');
  const reportSurplusHint = $('giftReportSurplusHint');
  const canImportFromReport = Boolean(selected);
  reportSurplusButton.hidden = !selected;
  reportSurplusHint.hidden = !selected;
  reportSurplusButton.disabled = !ready || !canImportFromReport;
  if (!selected) return;

  const entries = Array.isArray(selected.entries) ? selected.entries : [];
  const products = Array.isArray(selected.products) ? selected.products : [];
  const balance = basketIncome(selected) - basketExpense(selected);
  const reportSurplus = Math.max(-Number(reportNetBalance), 0);
  const reportSurplusCredited = getGiftReportSurplusCredited(baskets);
  const availableReportSurplus = Math.max(reportSurplus - reportSurplusCredited, 0);
  $('giftSelectedBasketName').textContent = selected.name;
  $('giftSelectedBasketSummary').textContent = `Số dư hiện tại: ${money(balance)} · ${balance < 0 ? 'Đang âm' : 'Dư'} (Thu ${money(basketIncome(selected))} − Chi ${money(basketExpense(selected))}).`;
  reportSurplusHint.textContent = reportNetBalance > 0
    ? `Báo cáo tháng đang nợ ${money(reportNetBalance)}; chưa có tiền dư để cộng.`
    : `Báo cáo tháng đang dư ${money(reportSurplus)}; còn ${money(availableReportSurplus)} chưa cộng vào giỏ nào.`;
  reportSurplusButton.disabled = !ready || !canImportFromReport;
  reportSurplusButton.textContent = availableReportSurplus > 0
    ? `＋ Cộng ${money(availableReportSurplus)} từ Báo cáo tháng`
    : '＋ Cộng tiền dư từ báo cáo';
  $('giftEntryCount').textContent = `${entries.length} giao dịch`;
  $('giftProductCount').textContent = `${products.length} sản phẩm`;
  $('giftProductTotal').textContent = `Tổng giá dự kiến: ${money(productTotal(selected))}`;
  $('giftEntryRows').innerHTML = entries.length
    ? entries.slice().sort((a, b) => String(b.date).localeCompare(String(a.date))).map(entry => {
      const income = entry.type === 'income';
      const reportEntry = entry.source === 'monthly-report-surplus';
      const entryActions = reportEntry ? '<span class="gift-source-note">Tự liên kết</span>' : renderActions('entry', entry.id, ready);
      const amount = `${income ? '+' : '−'}${money(entry.amount)}`;
      return `<tr>
        <td>${escapeHTML(String(entry.date || '').split('-').reverse().join('/'))}</td>
        <td>
          ${escapeHTML(entry.title)}
          <details class="gift-mobile-details">
            <summary>Xem thêm</summary>
            <div class="gift-mobile-info">
              <span>Loại</span><strong>${income ? 'Thu' : 'Chi'}</strong>
              <span>Số tiền</span><strong>${amount}</strong>
              <span>Thao tác</span><div class="gift-mobile-actions">${entryActions}</div>
            </div>
          </details>
        </td>
        <td><span class="gift-type-tag ${income ? 'income' : 'expense'}">${income ? 'Thu' : 'Chi'}</span>${reportEntry ? '<small class="gift-source-note">Báo cáo tháng</small>' : ''}</td>
        <td class="amount ${income ? 'green' : 'red'}">${amount}</td>
        <td>${entryActions}</td>
      </tr>`;
    }).join('')
    : '<tr><td class="empty" colspan="5">Chưa có khoản thu chi nào.</td></tr>';
  $('giftProductRows').innerHTML = products.length
    ? products.map(product => {
      const subtotal = money(Number(product.quantity) * Number(product.unitPrice));
      const actions = renderActions('product', product.id, ready);
      return `<tr>
        <td>
          <strong>${escapeHTML(product.name)}</strong>${product.note ? `<small class="gift-product-note">${escapeHTML(product.note)}</small>` : ''}
          <details class="gift-mobile-details">
            <summary>Xem thêm</summary>
            <div class="gift-mobile-info">
              <span>Số lượng</span><strong>${escapeHTML(product.quantity)} ${escapeHTML(product.unit || 'món')}</strong>
              <span>Đơn giá</span><strong>${money(product.unitPrice)}</strong>
              <span>Tạm tính</span><strong>${subtotal}</strong>
              <span>Thao tác</span><div class="gift-mobile-actions">${actions}</div>
            </div>
          </details>
        </td>
        <td>${escapeHTML(product.quantity)} ${escapeHTML(product.unit || 'món')}</td>
        <td>${money(product.unitPrice)}</td>
        <td>${subtotal}</td>
        <td>${actions}</td>
      </tr>`;
    }).join('')
    : '<tr><td class="empty" colspan="5">Chưa có sản phẩm trong giỏ.</td></tr>';
}

export function openGiftForm(type, basket, record, availableBaskets = []) {
  const form = $('giftModalForm');
  const today = dateKey(new Date());
  if (type === 'basket') {
    $('giftModalTitle').textContent = record ? 'Sửa giỏ quà' : 'Thêm giỏ quà';
    form.innerHTML = `<input type="hidden" name="formType" value="basket"><input type="hidden" name="id" value="${escapeHTML(record?.id || '')}">
      <div class="field"><label for="giftName">Tên giỏ *</label><input id="giftName" name="name" maxlength="80" required value="${escapeHTML(record?.name || '')}" placeholder="Ví dụ: Giỏ quà ông bà"></div>
      <div class="modal-actions"><button class="btn secondary" type="button" data-gift-modal-close>Hủy</button><button class="btn" type="submit">Lưu giỏ</button></div>`;
  } else if (type === 'entry') {
    const income = record?.type === 'income';
    $('giftModalTitle').textContent = record?.id ? 'Sửa khoản thu chi' : income ? 'Thêm khoản Thu' : 'Ghi khoản chi';
    form.innerHTML = `<input type="hidden" name="formType" value="entry"><input type="hidden" name="id" value="${escapeHTML(record?.id || '')}"><input type="hidden" name="basketId" value="${escapeHTML(basket.id)}">
      <div class="gift-form-grid">
        <div class="field"><label for="giftEntryType">Loại giao dịch *</label><select id="giftEntryType" name="type"><option value="income"${income ? ' selected' : ''}>Thu · cộng vào số dư</option><option value="expense"${record && !income ? ' selected' : ''}>Chi · trừ khỏi số dư</option></select></div>
        <div class="field"><label for="giftEntryDate">Ngày *</label><input id="giftEntryDate" name="date" type="date" required value="${escapeHTML(record?.date || today)}"></div>
        <div class="field gift-form-wide"><label for="giftEntryTitle">Nội dung *</label><input id="giftEntryTitle" name="title" maxlength="120" required value="${escapeHTML(record?.title || '')}" placeholder="Ví dụ: Góp quỹ, mua bánh kẹo"></div>
        <div class="field gift-form-wide"><label for="giftEntryAmount">Số tiền (VNĐ) *</label><input id="giftEntryAmount" name="amount" type="number" min="1" step="1" required value="${escapeHTML(record?.amount || '')}"></div>
      </div>
      <div class="modal-actions"><button class="btn secondary" type="button" data-gift-modal-close>Hủy</button><button class="btn" type="submit">Lưu giao dịch</button></div>`;
  } else if (type === 'product-copy') {
    $('giftModalTitle').textContent = 'Nhân bản sản phẩm';
    form.innerHTML = `<input type="hidden" name="formType" value="product-copy"><input type="hidden" name="basketId" value="${escapeHTML(basket.id)}"><input type="hidden" name="productId" value="${escapeHTML(record.id)}">
      <p class="gift-copy-product-summary">Sản phẩm: <strong>${escapeHTML(record.name)}</strong> · ${escapeHTML(record.quantity)} ${escapeHTML(record.unit || 'món')} · ${money(Number(record.quantity) * Number(record.unitPrice || 0))}</p>
      <div class="field"><label for="giftCopyDestination">Nhân bản vào *</label><select id="giftCopyDestination" name="targetBasketId" required><option value="${escapeHTML(basket.id)}" selected>Tại giỏ hiện tại · ${escapeHTML(basket.name)}</option>${availableBaskets.map((destination, index) => destination.id === basket.id ? '' : `<option value="${escapeHTML(destination.id)}">Sang Giỏ ${index + 1} · ${escapeHTML(destination.name)}</option>`).join('')}</select></div>
      <div class="modal-actions"><button class="btn secondary" type="button" data-gift-modal-close>Hủy</button><button class="btn" type="submit">Nhân bản sản phẩm</button></div>`;
  } else {
    $('giftModalTitle').textContent = record ? 'Sửa sản phẩm' : 'Thêm sản phẩm gói quà';
    form.innerHTML = `<input type="hidden" name="formType" value="product"><input type="hidden" name="id" value="${escapeHTML(record?.id || '')}"><input type="hidden" name="basketId" value="${escapeHTML(basket.id)}">
      <div class="gift-form-grid">
        <div class="field gift-form-wide"><label for="giftProductName">Tên sản phẩm *</label><input id="giftProductName" name="name" maxlength="100" required value="${escapeHTML(record?.name || '')}" placeholder="Ví dụ: Bánh, trà, hạt dinh dưỡng"></div>
        <div class="field"><label for="giftProductQuantity">Số lượng *</label><input id="giftProductQuantity" name="quantity" type="number" min="0.01" step="0.01" required value="${escapeHTML(record?.quantity ?? 1)}"></div>
        <div class="field"><label for="giftProductUnit">Đơn vị</label><input id="giftProductUnit" name="unit" maxlength="24" value="${escapeHTML(record?.unit || 'món')}" placeholder="hộp, chai, kg..."></div>
        <div class="field gift-form-wide"><label for="giftProductPrice">Đơn giá dự kiến (VNĐ)</label><input id="giftProductPrice" name="unitPrice" type="number" min="0" step="1" value="${escapeHTML(record?.unitPrice ?? 0)}"></div>
        <div class="field gift-form-wide"><label for="giftProductNote">Ghi chú</label><input id="giftProductNote" name="note" maxlength="160" value="${escapeHTML(record?.note || '')}" placeholder="Tùy chọn"></div>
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
