import { $, currentMonth, dateKey, clearLegacyLocalData, money } from './modules/data.js';
import { observeAuth, login, loginWithGoogle, loginWithGoogleRedirect, completeGoogleRedirect, logout, sendPasswordReset, observeTransactions, writeTransactions, observeGoldPurchases, writeGoldPurchases, observeGoldContributions, writeGoldContributionChanges, removeGoldContribution, observeGiftBaskets, writeGiftBasketChanges, replaceGiftBaskets, saveCollaborativeGiftDrawing, observeGiftDrawingPresence, observeMergedContributionMonthGroups, writeMergedContributionMonthGroups, observeHouseholdSettings, writeHouseholdSettings } from './modules/firebase.js';
import { getDailyLimitDebtBalance, renderReports } from './modules/reports.js';
import { getFilteredTransactions } from './modules/transactions.js';
import { getMergedContributionMonthGroups, getVisibleContributionColumns, renderGoldFund, saveMergedContributionMonthGroups, saveVisibleContributionColumns } from './modules/gold.js';
import { openModal, closeModal, fillCategories } from './modules/modal.js';
import { initNavigation } from './modules/navigation.js';
import { exportMonthlyReport, readTransactionsFile } from './modules/excel.js';
import { closeGiftForm, openGiftForm, renderGiftLists } from './modules/gifts.js';
import { calculateGiftNotesTotal, createGiftDrawing, exportGiftDrawingImage, getGiftDrawingCollaboratorColor, isValidGiftDrawing } from './modules/gift-drawing.js';

let transactions = [];
let goldPurchases = [];
let goldContributions = [];
let giftBaskets = [];
let currentAuthUser = null;
let giftPresenceSession;
let giftPresenceHeartbeat;
let giftPresencePublishTimer;
let giftDrawingCollaborators = [];
let localGiftDrawingPresence = {};
let giftPresenceErrorReported = false;
let giftDrawingTitleDirty = false;
let giftDrawingNotesDirty = false;
function giftDrawingUserName(user) {
  return (user.displayName || user.email?.split('@')[0] || 'Người dùng').slice(0, 40);
}

const quarantinedGiftDrawings = new Map();
const reportedInvalidGiftDrawings = new Set();
const GIFT_LIST_ID = 'gift-list';
let cloudReady = false;
let goldCloudReady = false;
let goldContributionsCloudReady = false;
let householdSettingsCloudReady = false;
let stopTransactionListener;
let stopGoldPurchaseListener;
let stopGoldContributionListener;
let stopGiftBasketListener;
let stopMergedContributionGroupsListener;
let stopHouseholdSettingsListener;
let mergedContributionGroupsCloudReady = false;
let editingGoldPurchaseId = null;
let giftBasketsCloudReady = false;
let giftBasketMigrationInProgress = false;
const goldContributionColumnPicker = $('goldContributionColumnPicker');
const visibleContributionColumns = getVisibleContributionColumns();
const giftDrawingEditor = createGiftDrawing($('giftDrawingCanvas'), {
  colorInput: $('giftDrawingColor'),
  undoButton: $('giftDrawingUndo'),
  redoButton: $('giftDrawingRedo'),
  clearButton: $('giftDrawingClear'),
  penButton: $('giftDrawingPen'),
  eraserButton: $('giftDrawingEraser'),
  numberButton: $('giftDrawingNumber'),
  status: $('giftDrawingStatus'),
  getIdentity: () => currentAuthUser ? {
    uid: currentAuthUser.uid,
    name: giftDrawingUserName(currentAuthUser)
  } : null,
  onPresenceChange: presence => {
    localGiftDrawingPresence = presence;
    $('saveGiftDrawing').disabled = !giftBasketsCloudReady || presence.isDrawing;
    if (giftPresencePublishTimer) return;
    giftPresencePublishTimer = window.setTimeout(() => {
      giftPresencePublishTimer = undefined;
      giftPresenceSession?.publish(localGiftDrawingPresence);
    }, 100);
    renderGiftDrawingPresence();
  }
});
goldContributionColumnPicker.querySelectorAll('[data-contribution-column-toggle]').forEach(input => {
  input.checked = visibleContributionColumns.has(input.dataset.contributionColumnToggle);
});

function render() {
  renderReports(transactions);
  renderGoldFund(goldPurchases, goldContributions, goldContributionsCloudReady);
  renderGiftLists(giftBaskets[0] || null, giftBasketsCloudReady);
}

function sameRecords(current, incoming) {
  if (current.length !== incoming.length) return false;
  const currentById = new Map(current.map(record => [record.id, JSON.stringify(record)]));
  return incoming.every(record => currentById.get(record.id) === JSON.stringify(record));
}

function refreshGoldMergeButtons() {
  const ready = mergedContributionGroupsCloudReady;
  $('goldMergeMonths').disabled = !ready;
  $('goldUngroupMonths').disabled = !ready || getMergedContributionMonthGroups().length === 0;
}

refreshGoldMergeButtons();

function syncMergedContributionMonthGroups(groups, previousGroups) {
  writeMergedContributionMonthGroups(groups).catch(error => {
    console.error('Không thể đồng bộ nhóm đợt đã gộp:', error);
    if (JSON.stringify(getMergedContributionMonthGroups()) === JSON.stringify(groups)) {
      saveMergedContributionMonthGroups(previousGroups);
      refreshGoldMergeButtons();
      renderGoldFund(goldPurchases, goldContributions, goldContributionsCloudReady);
    }
    toast('Không thể lưu nhóm tháng lên Firebase. Kiểm tra kết nối rồi thử lại.');
  });
}

function toast(message) {
  $('toast').textContent = message;
  $('toast').classList.add('show');
  setTimeout(() => $('toast').classList.remove('show'), 3500);
}

try {
  clearLegacyLocalData();
} catch (error) {
  console.error('Không thể xóa dữ liệu cũ khỏi bộ nhớ trình duyệt:', error);
}

function showAuthError(message) {
  $('authError').textContent = message;
  $('authError').hidden = !message;
}

function showAuthNotice(message) {
  $('authNotice').textContent = message;
  $('authNotice').hidden = !message;
}

function googleAuthErrorMessage(error) {
  const messages = {
    'auth/account-exists-with-different-credential': 'Email này đã được đăng ký bằng phương thức đăng nhập khác. Hãy đăng nhập bằng phương thức đó.',
    'auth/cancelled-popup-request': 'Một cửa sổ đăng nhập khác đang được mở. Vui lòng thử lại.',
    'auth/popup-blocked': 'Trình duyệt đã chặn cửa sổ đăng nhập Google. Hãy cho phép popup cho trang này rồi thử lại.',
    'auth/popup-closed-by-user': 'Cửa sổ đăng nhập đã bị đóng trước khi hoàn tất.',
    'auth/operation-not-allowed': 'Firebase Authentication chưa bật phương thức đăng nhập bằng Google.',
    'auth/unauthorized-domain': 'Tên miền hiện tại chưa được cho phép trong Firebase Authentication.',
    'auth/network-request-failed': 'Không kết nối được Firebase. Kiểm tra mạng rồi thử lại.',
    'auth/invalid-api-key': 'Cấu hình Firebase không hợp lệ. Kiểm tra API key của ứng dụng.',
    'auth/web-storage-unsupported': 'Trình duyệt đang chặn bộ nhớ cần thiết để đăng nhập. Hãy bật cookie/bộ nhớ trang web rồi thử lại.'
  };
  const message = messages[error.code] || 'Đăng nhập bằng Google thất bại. Vui lòng thử lại.';
  return error.code ? `${message} (mã lỗi: ${error.code})` : message;
}

function showApp(user) {
  const email = user.email || 'Đã đăng nhập';
  $('signedInEmail').textContent = email;
  const accountTrigger = $('signedInEmail').closest('summary');
  accountTrigger.title = email;
  accountTrigger.setAttribute('aria-label', `${email}, mở menu tài khoản`);
  $('authScreen').hidden = true;
  $('appShell').hidden = false;
}

async function persist(message) {
  render();
  if (!cloudReady) {
    toast('Firebase chưa sẵn sàng; thay đổi chưa được lưu. Vui lòng chờ đồng bộ rồi thử lại.');
    return;
  }
  try {
    await writeTransactions(transactions);
    if (message) toast(message);
  } catch (error) {
    console.error('Không thể lưu giao dịch lên Firebase:', error);
    toast('Lưu giao dịch lên Firebase thất bại; thay đổi chưa được lưu. Kiểm tra kết nối và thử lại.');
  }
}

async function persistGoldPurchases(message) {
  renderGoldFund(goldPurchases, goldContributions, goldContributionsCloudReady);
  if (!goldCloudReady) {
    toast('Firebase chưa sẵn sàng; thay đổi quỹ vàng chưa được lưu. Vui lòng thử lại sau.');
    return;
  }
  try {
    await writeGoldPurchases(goldPurchases);
    if (message) toast(message);
  } catch (error) {
    console.error('Không thể lưu quỹ vàng lên Firebase:', error);
    toast('Lưu quỹ vàng lên Firebase thất bại; thay đổi chưa được lưu. Vui lòng thử lại.');
  }
}

function createGoldContribution(month, id = month, order = 1) {
  return {
    id,
    month,
    order,
    thanhHoaKpi: 0,
    thanhHoaSalary: 0,
    thanhHoaTarget: 0,
    ngocYenKpi: 0,
    ngocYenSalary: 0,
    ngocYenTarget: 0,
    cash: 0,
    fund: 0,
    pig: 0,
    extra: 0,
    debt: 0,
    purchaseDate: '',
    status: 'CHƯA MUA'
  };
}

async function persistGoldContributions(contributions) {
  renderGoldFund(goldPurchases, goldContributions, goldContributionsCloudReady);
  if (!goldContributionsCloudReady) {
    toast('Firebase chưa sẵn sàng; thay đổi tích góp chưa được lưu. Vui lòng thử lại sau.');
    return;
  }
  try {
    await writeGoldContributionChanges(contributions);
  } catch (error) {
    console.error('Không thể lưu khoản tích góp lên Firebase:', error);
    if (error.code === 'PERMISSION_DENIED') {
      toast('Firebase từ chối quyền ghi (PERMISSION_DENIED). Hãy publish Database Rules cho nhánh households/quanlygiadinh-94ced.');
      return;
    }
    const reason = error.code || error.message || 'không rõ nguyên nhân';
    toast(`Lưu Firebase thất bại (${reason}); thay đổi chưa được lưu.`);
  }
}

function giftId() {
  return crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function defaultGiftBaskets() {
  return [{
    id: GIFT_LIST_ID,
    name: 'Danh sách Quà Tết',
    products: [],
    entries: []
  }];
}

function consolidateGiftBaskets(baskets) {
  const uniqueRecords = records => {
    const seenIds = new Set();
    return records.map(record => {
      let id = record.id;
      while (seenIds.has(id)) id = giftId();
      seenIds.add(id);
      return { ...record, id };
    });
  };
  const entries = uniqueRecords(baskets.flatMap(basket => basket.entries || []));
  const products = uniqueRecords(baskets.flatMap(basket => basket.products || []));
  const importedSurplus = entries
    .filter(entry => entry.source === 'monthly-report-surplus')
    .reduce((total, entry) => total + Number(entry.amount || 0), 0);
  const reportSurplusCredited = Math.max(
    importedSurplus,
    ...baskets.map(basket => Number(basket.reportSurplusCredited) || 0),
    0
  );
  const drawing = baskets
    .map(basket => basket.drawing || quarantinedGiftDrawings.get(basket.id))
    .find(Boolean);
  return {
    id: GIFT_LIST_ID,
    name: 'Danh sách Quà Tết',
    entries,
    products,
    reportSurplusCredited,
    ...(drawing ? { drawing } : {})
  };
}

function isCanonicalGiftList(baskets) {
  return baskets.length === 1 && baskets[0].id === GIFT_LIST_ID;
}

function decodeGiftBaskets(value) {
  if (value === null) return { baskets: [], invalidDrawingIds: [] };
  if (!Array.isArray(value) || value.some(basket =>
    !basket || typeof basket !== 'object' || typeof basket.id !== 'string' || typeof basket.name !== 'string'
    || (basket.products !== undefined && (!Array.isArray(basket.products) || basket.products.some(product =>
      !product || typeof product !== 'object' || typeof product.id !== 'string' || typeof product.name !== 'string'
    )))
    || (basket.entries !== undefined && (!Array.isArray(basket.entries) || basket.entries.some(entry =>
      !entry || typeof entry !== 'object' || typeof entry.id !== 'string' || typeof entry.title !== 'string'
    )))
  )) {
    throw new Error('Dữ liệu Quà Tết trên Firebase không hợp lệ.');
  }
  const invalidDrawingIds = [];
  const baskets = value.map(basket => {
    const { drawing, ...record } = basket;
    const validDrawing = drawing !== undefined && isValidGiftDrawing(drawing);
    if (drawing !== undefined && !validDrawing) {
      quarantinedGiftDrawings.set(basket.id, drawing);
      invalidDrawingIds.push(basket.id);
    } else {
      quarantinedGiftDrawings.delete(basket.id);
    }
    return {
      ...record,
      ...(validDrawing ? { drawing } : {}),
      products: Array.isArray(basket.products) ? basket.products : [],
      entries: Array.isArray(basket.entries) ? basket.entries : []
    };
  });
  return { baskets, invalidDrawingIds };
}

async function saveGiftList(list, message) {
  if (!giftBasketsCloudReady) {
    toast('Firebase chưa sẵn sàng; thay đổi danh sách Quà Tết chưa được lưu. Vui lòng thử lại sau.');
    return false;
  }
  try {
    const hasReplacementDrawing = list.drawing !== undefined && isValidGiftDrawing(list.drawing);
    const quarantinedDrawing = quarantinedGiftDrawings.get(list.id);
    const record = !hasReplacementDrawing && quarantinedDrawing !== undefined
      ? { ...list, drawing: quarantinedDrawing }
      : list;
    await writeGiftBasketChanges([record]);
    if (hasReplacementDrawing) {
      quarantinedGiftDrawings.delete(list.id);
      reportedInvalidGiftDrawings.delete(list.id);
    }
    giftBaskets = [list];
    renderGiftLists(list, giftBasketsCloudReady);
    if (message) toast(message);
    return true;
  } catch (error) {
    console.error('Không thể lưu danh sách Quà Tết lên Firebase:', error);
    toast(error.code === 'PERMISSION_DENIED'
      ? 'Firebase từ chối quyền ghi danh sách Quà Tết. Kiểm tra Database Rules.'
      : 'Lưu danh sách Quà Tết thất bại. Kiểm tra kết nối rồi thử lại.');
    return false;
  }
}

function updateGiftDrawingTotal() {
  const { total, unpricedCount } = calculateGiftNotesTotal($('giftDrawingNotes').value);
  $('giftDrawingTotal').textContent = unpricedCount
    ? `Tạm tính: ${money(total)} · chưa tính ${unpricedCount} mục thiếu giá`
    : `Tổng tiền giỏ quà: ${money(total)}`;
}

function renderGiftDrawingPresence() {
  const container = $('giftDrawingPresence');
  if (!container) return;
  const participants = [];
  if (currentAuthUser) {
    participants.push({
      name: giftDrawingUserName(currentAuthUser),
      color: getGiftDrawingCollaboratorColor(currentAuthUser.uid),
      isDrawing: Boolean(localGiftDrawingPresence.isDrawing),
      isSelf: true
    });
  }
  giftDrawingCollaborators.forEach(peer => {
    participants.push({
      name: peer.name || 'Người dùng',
      color: peer.color,
      isDrawing: Boolean(peer.isDrawing),
      isSelf: false
    });
  });
  const signature = JSON.stringify({
    error: giftPresenceErrorReported,
    participants: participants.map(({ name, color, isDrawing, isSelf }) => ({ name, color, isDrawing, isSelf }))
  });
  if (container.dataset.signature === signature) return;
  container.dataset.signature = signature;
  container.replaceChildren();
  participants.forEach(participant => {
    const chip = document.createElement('span');
    chip.className = `gift-drawing-presence-chip${participant.isSelf ? ' is-self' : ''}${participant.isDrawing ? ' is-drawing' : ''}`;
    if (participant.color) chip.style.setProperty('--collaborator-color', participant.color);
    chip.textContent = `${participant.isSelf ? 'Bạn' : participant.name} · ${participant.isDrawing ? 'đang vẽ' : 'đang xem'}`;
    container.append(chip);
  });
  if (giftPresenceErrorReported) {
    const error = document.createElement('span');
    error.className = 'gift-drawing-presence-error';
    error.textContent = 'Không đồng bộ trực tiếp';
    container.append(error);
  }
  container.dataset.syncState = giftPresenceErrorReported ? 'error' : 'connected';
  container.setAttribute('aria-label', participants.length
    ? `Đang cộng tác: ${participants.map(person => person.name).join(', ')}`
    : 'Chưa có người cộng tác');
}

function stopGiftDrawingCollaboration() {
  if (giftPresencePublishTimer) {
    window.clearTimeout(giftPresencePublishTimer);
    giftPresencePublishTimer = undefined;
  }
  if (giftPresenceHeartbeat) {
    window.clearInterval(giftPresenceHeartbeat);
    giftPresenceHeartbeat = undefined;
  }
  giftPresenceSession?.stop();
  giftPresenceSession = undefined;
  giftDrawingCollaborators = [];
  giftDrawingEditor.setCollaborators([]);
  renderGiftDrawingPresence();
}

function startGiftDrawingCollaboration() {
  stopGiftDrawingCollaboration();
  if (!currentAuthUser) return;
  giftPresenceErrorReported = false;
  const identity = {
    uid: currentAuthUser.uid,
    name: giftDrawingUserName(currentAuthUser)
  };
  let session;
  session = observeGiftDrawingPresence(GIFT_LIST_ID, identity, peers => {
    if (giftPresenceSession !== session) return;
    giftPresenceErrorReported = false;
    giftDrawingEditor.setCollaborators(peers);
    giftDrawingCollaborators = giftDrawingEditor.getCollaborators();
    renderGiftDrawingPresence();
  }, error => {
    console.error('Không thể đồng bộ sự hiện diện khi vẽ sơ đồ:', error);
    giftPresenceErrorReported = true;
    renderGiftDrawingPresence();
  });
  giftPresenceSession = session;
  session.publish(giftDrawingEditor.getPresenceState());
  giftPresenceHeartbeat = window.setInterval(() => {
    session.publish(giftDrawingEditor.getPresenceState());
  }, 10000);
  renderGiftDrawingPresence();
}

function openGiftDrawing() {
  const list = giftBaskets[0];
  if (!list) {
    toast('Danh sách Quà Tết chưa sẵn sàng để vẽ sơ đồ.');
    return;
  }
  stopGiftDrawingCollaboration();
  $('giftDrawingBackdrop').classList.add('show');
  giftDrawingEditor.load(isValidGiftDrawing(list.drawing) ? list.drawing : undefined);
  if (quarantinedGiftDrawings.has(list.id)) {
    $('giftDrawingStatus').textContent = 'Sơ đồ cũ không đọc được; hãy vẽ lại để thay thế.';
  }
  $('giftDrawingCaption').value = list.drawing?.title || '';
  $('giftDrawingNotes').value = list.drawing?.notes || '';
  giftDrawingTitleDirty = false;
  giftDrawingNotesDirty = false;
  updateGiftDrawingTotal();
  $('saveGiftDrawing').disabled = !giftBasketsCloudReady;
  startGiftDrawingCollaboration();
  $('giftDrawingCanvas').focus();
}

function closeGiftDrawing() {
  $('giftDrawingBackdrop').classList.remove('show');
  stopGiftDrawingCollaboration();
  $('giftDrawPlan').focus();
}

async function exportCurrentGiftDrawing() {
  const { drawing: sharedDrawing } = giftDrawingEditor.getCollaborativeDrawing();
  const drawing = {
    ...sharedDrawing,
    title: $('giftDrawingCaption').value.trim(),
    notes: $('giftDrawingNotes').value.trim()
  };
  if (!isValidGiftDrawing(drawing)) {
    toast('Sơ đồ vượt giới hạn hỗ trợ. Hãy xóa bớt nét hoặc ghi chú rồi thử lại.');
    return;
  }

  try {
    const image = exportGiftDrawingImage(drawing);
    const blob = await new Promise(resolve => image.toBlob(resolve, 'image/png'));
    if (!blob) throw new Error('Không thể mã hóa sơ đồ thành ảnh PNG.');
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'so-do-qua-tet.png';
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast('Đã xuất sơ đồ Quà Tết ra ảnh PNG.');
  } catch (error) {
    console.error('Không thể xuất sơ đồ Quà Tết:', error);
    toast(error.message || 'Xuất hình sơ đồ Quà Tết thất bại.');
  }
}

function mergeRemoteDrawingIntoOpenEditor(list) {
  if (!$('giftDrawingBackdrop').classList.contains('show') || !list) return;
  giftDrawingEditor.mergeRemoteDrawing(isValidGiftDrawing(list.drawing) ? list.drawing : undefined);
  if (!giftDrawingTitleDirty) $('giftDrawingCaption').value = list.drawing?.title || '';
  if (!giftDrawingNotesDirty) {
    $('giftDrawingNotes').value = list.drawing?.notes || '';
    updateGiftDrawingTotal();
  }
}

function startGiftBasketSync() {
  stopGiftBasketListener?.();
  giftBasketsCloudReady = false;
  renderGiftLists(giftBaskets[0] || null, false);
  let firstSnapshot = true;
  stopGiftBasketListener = observeGiftBaskets(async remoteBaskets => {
    let nextBaskets;
    try {
      const decoded = decodeGiftBaskets(remoteBaskets);
      nextBaskets = decoded.baskets;
      const invalidDrawingIds = new Set(decoded.invalidDrawingIds);
      decoded.invalidDrawingIds.forEach(id => {
        if (reportedInvalidGiftDrawings.has(id)) return;
        reportedInvalidGiftDrawings.add(id);
        console.error(`Sơ đồ Quà Tết của danh sách ${id} không đọc được.`);
        toast('Sơ đồ cũ không đọc được; dữ liệu thu/chi vẫn được tải. Bạn có thể vẽ lại để thay thế.');
      });
      for (const id of reportedInvalidGiftDrawings) {
        if (!invalidDrawingIds.has(id)) reportedInvalidGiftDrawings.delete(id);
      }
    } catch (error) {
      giftBasketsCloudReady = false;
      console.error('Dữ liệu Quà Tết trên Firebase không hợp lệ:', error);
      toast(error.message);
      return;
    }

    if (giftBasketMigrationInProgress) return;

    if (firstSnapshot) {
      firstSnapshot = false;
      if (isCanonicalGiftList(nextBaskets)) {
        giftBaskets = nextBaskets;
        giftBasketsCloudReady = true;
        mergeRemoteDrawingIntoOpenEditor(giftBaskets[0]);
        render();
        return;
      }

      giftBaskets = [nextBaskets.length ? consolidateGiftBaskets(nextBaskets) : defaultGiftBaskets()[0]];
      renderGiftLists(giftBaskets[0], false);
      giftBasketMigrationInProgress = true;
      try {
        await replaceGiftBaskets(giftBaskets);
        giftBasketsCloudReady = true;
        render();
      } catch (error) {
        giftBasketsCloudReady = false;
        console.error('Không thể hợp nhất danh sách Quà Tết trên Firebase:', error);
        toast('Không thể lưu danh sách Quà Tết đã hợp nhất. Kiểm tra kết nối rồi thử lại.');
        renderGiftLists(giftBaskets[0], false);
      } finally {
        giftBasketMigrationInProgress = false;
      }
      return;
    }

    if (!isCanonicalGiftList(nextBaskets)) {
      giftBaskets = [consolidateGiftBaskets(nextBaskets)];
      giftBasketsCloudReady = false;
      renderGiftLists(giftBaskets[0], false);
      giftBasketMigrationInProgress = true;
      try {
        await replaceGiftBaskets(giftBaskets);
        giftBasketsCloudReady = true;
        render();
      } catch (error) {
        console.error('Không thể hợp nhất danh sách Quà Tết trên Firebase:', error);
        toast('Không thể lưu danh sách Quà Tết đã hợp nhất. Kiểm tra kết nối rồi thử lại.');
      } finally {
        giftBasketMigrationInProgress = false;
      }
      return;
    }

    if (sameRecords(giftBaskets, nextBaskets)) return;
    giftBaskets = nextBaskets;
    giftBasketsCloudReady = true;
    mergeRemoteDrawingIntoOpenEditor(giftBaskets[0]);
    renderGiftLists(giftBaskets[0], true);
  }, error => {
    giftBasketsCloudReady = false;
    console.error('Không thể đồng bộ danh sách Quà Tết qua Firebase:', error);
    toast(error.code === 'PERMISSION_DENIED'
      ? 'Firebase từ chối quyền truy cập danh sách Quà Tết. Kiểm tra Database Rules.'
      : 'Không thể đồng bộ danh sách Quà Tết. Kiểm tra kết nối rồi thử lại.');
    renderGiftLists(giftBaskets[0] || null, false);
  });
}

async function persistGoldContribution(contribution) {
  await persistGoldContributions([contribution]);
}

function openGoldAdjustment(contributionId, adjustmentId = '') {
  const contribution = goldContributions.find(item => item.id === contributionId);
  const adjustments = Array.isArray(contribution?.adjustments) ? contribution.adjustments : [];
  const adjustment = adjustments.find(item => item.id === adjustmentId);
  if (adjustmentId && !adjustment) {
    toast('Không tìm thấy khoản điều chỉnh cần sửa.');
    return;
  }
  const today = dateKey(new Date());
  $('goldAdjustmentForm').reset();
  $('goldAdjustmentContributionId').value = contributionId;
  $('goldAdjustmentId').value = adjustmentId;
  $('goldAdjustmentTitle').textContent = adjustment ? 'Sửa điều chỉnh' : 'Thêm điều chỉnh';
  $('goldAdjustmentType').value = adjustment?.type || 'subtract';
  $('goldAdjustmentAmount').value = adjustment?.amount || '';
  $('goldAdjustmentDate').value = adjustment?.date || today;
  $('goldAdjustmentDate').max = today;
  $('goldAdjustmentNote').value = adjustment?.note || '';
  $('goldAdjustmentBackdrop').classList.add('show');
  $('goldAdjustmentAmount').focus();
}

function closeGoldAdjustment() {
  $('goldAdjustmentBackdrop').classList.remove('show');
  $('goldAdjustmentForm').reset();
}

function openGoldMergeModal() {
  if (!mergedContributionGroupsCloudReady) {
    toast('Đang đồng bộ nhóm đợt. Vui lòng thử lại sau giây lát.');
    return;
  }
  const groupedTokens = getMergedContributionMonthGroups().flat();
  const groupedMonths = new Set(groupedTokens.filter(token => /^\d{4}-(0[1-9]|1[0-2])$/.test(token)));
  const groupedEntryIds = new Set(groupedTokens
    .filter(token => token.startsWith('entry:'))
    .map(token => token.slice('entry:'.length)));
  const rows = [...$('goldContributionRows').querySelectorAll('tr[data-contribution-existing="true"]')];
  const options = $('goldMergeMonthOptions');
  options.replaceChildren();
  rows.forEach(row => {
    const { contributionId: id, contributionMonth: month, contributionOrder: order } = row.dataset;
    if (!id || !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) return;
    const label = document.createElement('label');
    const checkbox = document.createElement('input');
    const monthText = document.createElement('span');
    const token = `entry:${id}`;
    checkbox.type = 'checkbox';
    checkbox.value = token;
    checkbox.dataset.mergeEntry = token;
    checkbox.disabled = groupedMonths.has(month) || groupedEntryIds.has(id);
    monthText.textContent = `${month.slice(5, 7)}/${month.slice(0, 4)} · Đợt ${order || '1'}`;
    label.classList.toggle('is-disabled', checkbox.disabled);
    label.append(checkbox, monthText);
    options.append(label);
  });
  $('goldMergeBackdrop').classList.add('show');
}

function closeGoldMergeModal() {
  $('goldMergeBackdrop').classList.remove('show');
  $('goldMergeForm').reset();
  $('goldMergeMonthOptions').replaceChildren();
}

function openGoldUngroupModal() {
  if (!mergedContributionGroupsCloudReady) {
    toast('Đang đồng bộ nhóm đợt. Vui lòng thử lại sau giây lát.');
    return;
  }
  const groups = getMergedContributionMonthGroups();
  if (!groups.length) {
    refreshGoldMergeButtons();
    return;
  }
  const options = $('goldUngroupGroupOptions');
  options.replaceChildren();
  const renderedRowsById = new Map(
    [...$('goldContributionRows').querySelectorAll('tr[data-contribution-id]')]
      .map(row => [row.dataset.contributionId, row])
  );
  groups.forEach((group, index) => {
    const label = document.createElement('label');
    const radio = document.createElement('input');
    const groupText = document.createElement('span');
    radio.type = 'radio';
    radio.name = 'goldUngroupGroup';
    radio.value = JSON.stringify(group);
    radio.required = true;
    radio.checked = index === 0;
    groupText.textContent = group.map(token => {
      if (/^\d{4}-(0[1-9]|1[0-2])$/.test(token)) return `${token.slice(5, 7)}/${token.slice(0, 4)}`;
      const id = token.slice('entry:'.length);
      const contribution = goldContributions.find(item => item.id === id);
      const month = contribution?.month || id.slice(0, 7);
      const order = Number(renderedRowsById.get(id)?.dataset.contributionOrder) || Number(contribution?.order) || 1;
      return `${month.slice(5, 7)}/${month.slice(0, 4)} · Đợt ${order}`;
    }).join(' + ');
    label.append(radio, groupText);
    options.append(label);
  });
  $('goldUngroupBackdrop').classList.add('show');
}

function closeGoldUngroupModal() {
  $('goldUngroupBackdrop').classList.remove('show');
  $('goldUngroupForm').reset();
  $('goldUngroupGroupOptions').replaceChildren();
}

function deleteTransaction(id) {
  const transaction = transactions.find(item => item.id === id);
  const prompt = transaction?.type === 'debtPayment'
    ? `Xóa khoản thanh toán nợ ${new Intl.NumberFormat('vi-VN').format(transaction.amount)} ₫? Nợ lũy kế sẽ được tính lại.`
    : `Xóa giao dịch "${transaction?.title}"?`;
  if (transaction && confirm(prompt)) {
    transactions = transactions.filter(item => item.id !== id);
    void persist('Đã xóa giao dịch');
  }
}

function startGoldPurchaseSync() {
  stopGoldPurchaseListener?.();
  goldCloudReady = false;
  $('goldPurchaseSubmit').disabled = true;
  $('goldPurchaseToggle').disabled = true;
  let firstSnapshot = true;
  stopGoldPurchaseListener = observeGoldPurchases(async remotePurchases => {
    if (firstSnapshot) {
      firstSnapshot = false;
      goldPurchases = remotePurchases || [];
      goldCloudReady = true;
      $('goldPurchaseSubmit').disabled = false;
      $('goldPurchaseToggle').disabled = false;
      renderGoldFund(goldPurchases, goldContributions, goldContributionsCloudReady);
      return;
    }

    const nextPurchases = remotePurchases || [];
    if (sameRecords(goldPurchases, nextPurchases)) return;
    goldPurchases = nextPurchases;
    renderGoldFund(goldPurchases, goldContributions, goldContributionsCloudReady);
  }, error => {
    goldCloudReady = false;
    $('goldPurchaseSubmit').disabled = true;
    $('goldPurchaseToggle').disabled = true;
    console.error('Không thể đồng bộ quỹ vàng qua Firebase:', error);
    toast(error.code === 'PERMISSION_DENIED'
      ? 'Firebase từ chối quyền truy cập quỹ vàng. Kiểm tra Database Rules.'
      : 'Không thể đồng bộ quỹ vàng. Kiểm tra kết nối rồi thử lại.');
  });
}

function startGoldContributionSync() {
  stopGoldContributionListener?.();
  goldContributionsCloudReady = false;
  renderGoldFund(goldPurchases, goldContributions, goldContributionsCloudReady);
  let firstSnapshot = true;
  stopGoldContributionListener = observeGoldContributions(async remoteContributions => {
    if (firstSnapshot) {
      firstSnapshot = false;
      goldContributions = remoteContributions || [];
      goldContributionsCloudReady = true;
      renderGoldFund(goldPurchases, goldContributions, goldContributionsCloudReady);
      return;
    }

    const nextContributions = remoteContributions || [];
    if (sameRecords(goldContributions, nextContributions)) return;
    goldContributions = nextContributions;
    renderGoldFund(goldPurchases, goldContributions, goldContributionsCloudReady);
  }, error => {
    goldContributionsCloudReady = false;
    renderGoldFund(goldPurchases, goldContributions, false);
    console.error('Không thể đồng bộ danh sách tích góp qua Firebase:', error);
    toast(error.code === 'PERMISSION_DENIED'
      ? 'Firebase từ chối quyền truy cập danh sách tích góp. Kiểm tra Database Rules.'
      : 'Không thể đồng bộ danh sách tích góp. Kiểm tra kết nối rồi thử lại.');
  });
}

function startMergedContributionMonthGroupSync() {
  stopMergedContributionGroupsListener?.();
  mergedContributionGroupsCloudReady = false;
  refreshGoldMergeButtons();
  let firstSnapshot = true;
  stopMergedContributionGroupsListener = observeMergedContributionMonthGroups(remoteGroups => {
    if (firstSnapshot) {
      firstSnapshot = false;
      if (!Array.isArray(remoteGroups) && remoteGroups !== null) {
        mergedContributionGroupsCloudReady = false;
        refreshGoldMergeButtons();
        console.error('Dữ liệu nhóm đợt trên Firebase không hợp lệ:', remoteGroups);
        toast('Dữ liệu nhóm đợt trên Firebase không hợp lệ.');
        return;
      }
      saveMergedContributionMonthGroups(remoteGroups || []);
      mergedContributionGroupsCloudReady = true;
      refreshGoldMergeButtons();
      renderGoldFund(goldPurchases, goldContributions, goldContributionsCloudReady);
      return;
    }

    const nextGroups = remoteGroups === null ? [] : remoteGroups;
    if (!Array.isArray(nextGroups)) {
      mergedContributionGroupsCloudReady = false;
      refreshGoldMergeButtons();
      console.error('Dữ liệu nhóm đợt trên Firebase không hợp lệ:', remoteGroups);
      toast('Dữ liệu nhóm đợt trên Firebase không hợp lệ.');
      return;
    }
    const currentGroups = getMergedContributionMonthGroups();
    try {
      if (JSON.stringify(currentGroups) !== JSON.stringify(nextGroups)) {
        saveMergedContributionMonthGroups(nextGroups);
        renderGoldFund(goldPurchases, goldContributions, goldContributionsCloudReady);
      }
      mergedContributionGroupsCloudReady = true;
      refreshGoldMergeButtons();
    } catch (error) {
      mergedContributionGroupsCloudReady = false;
      refreshGoldMergeButtons();
      console.error('Không thể áp dụng nhóm đợt từ Firebase:', error);
      toast(error.message || 'Không thể áp dụng nhóm đợt từ Firebase.');
    }
  }, error => {
    mergedContributionGroupsCloudReady = false;
    refreshGoldMergeButtons();
    console.error('Không thể đồng bộ nhóm đợt qua Firebase:', error);
    toast(error.code === 'PERMISSION_DENIED'
      ? 'Firebase từ chối quyền truy cập nhóm đợt. Kiểm tra Database Rules.'
      : 'Không thể đồng bộ nhóm đợt. Kiểm tra kết nối rồi thử lại.');
  });
}

function setHouseholdSettingsControlsEnabled(enabled) {
  $('saveSettings').disabled = !enabled;
  goldContributionColumnPicker.querySelectorAll('[data-contribution-column-toggle]').forEach(input => {
    input.disabled = !enabled;
  });
}

function applyHouseholdSettings(settings) {
  const familyName = typeof settings?.familyName === 'string' && settings.familyName.trim()
    ? settings.familyName.trim()
    : 'Gia Đình';
  const savedColumns = settings?.visibleContributionColumnsInitialized === true
    ? (Array.isArray(settings.visibleContributionColumns) ? settings.visibleContributionColumns : [])
    : settings?.visibleContributionColumns;
  saveVisibleContributionColumns(Array.isArray(savedColumns) ? savedColumns : undefined);
  $('familyName').value = familyName;
  $('brandName').textContent = familyName;
  const columns = getVisibleContributionColumns();
  goldContributionColumnPicker.querySelectorAll('[data-contribution-column-toggle]').forEach(input => {
    input.checked = columns.has(input.dataset.contributionColumnToggle);
  });
}

async function persistHouseholdSettings(settings) {
  if (!householdSettingsCloudReady) {
    toast('Cài đặt Firebase chưa sẵn sàng; thay đổi chưa được lưu.');
    return false;
  }
  try {
    const updates = { ...settings };
    if (Array.isArray(updates.visibleContributionColumns)) {
      updates.visibleContributionColumnsInitialized = true;
      updates.visibleContributionColumns = updates.visibleContributionColumns.length
        ? updates.visibleContributionColumns
        : null;
    }
    await writeHouseholdSettings(updates);
    return true;
  } catch (error) {
    console.error('Không thể lưu cài đặt gia đình lên Firebase:', error);
    toast('Không thể lưu cài đặt lên Firebase. Kiểm tra kết nối rồi thử lại.');
    return false;
  }
}

function startHouseholdSettingsSync() {
  stopHouseholdSettingsListener?.();
  householdSettingsCloudReady = false;
  setHouseholdSettingsControlsEnabled(false);
  stopHouseholdSettingsListener = observeHouseholdSettings(settings => {
    if (settings !== null && (typeof settings !== 'object' || Array.isArray(settings))) {
      console.error('Cài đặt Firebase không hợp lệ:', settings);
      householdSettingsCloudReady = false;
      setHouseholdSettingsControlsEnabled(false);
      toast('Cài đặt gia đình trên Firebase không hợp lệ.');
      return;
    }
    applyHouseholdSettings(settings);
    householdSettingsCloudReady = true;
    setHouseholdSettingsControlsEnabled(true);
    renderGoldFund(goldPurchases, goldContributions, goldContributionsCloudReady);
  }, error => {
    householdSettingsCloudReady = false;
    setHouseholdSettingsControlsEnabled(false);
    console.error('Không thể đồng bộ cài đặt gia đình qua Firebase:', error);
    toast(error.code === 'PERMISSION_DENIED'
      ? 'Firebase từ chối quyền truy cập cài đặt gia đình.'
      : 'Không thể tải cài đặt gia đình từ Firebase. Kiểm tra kết nối rồi thử lại.');
  });
}

function startTransactionSync(user) {
  stopTransactionListener?.();
  cloudReady = false;
  transactions = [];
  goldPurchases = [];
  goldContributions = [];
  giftBaskets = [];
  quarantinedGiftDrawings.clear();
  reportedInvalidGiftDrawings.clear();
  giftBasketMigrationInProgress = false;
  saveMergedContributionMonthGroups([]);
  applyHouseholdSettings(null);
  showApp(user);
  render();
  startHouseholdSettingsSync();
  startGoldPurchaseSync();
  startGoldContributionSync();
  startGiftBasketSync();
  startMergedContributionMonthGroupSync();
  let firstSnapshot = true;
  stopTransactionListener = observeTransactions(async remoteTransactions => {
    if (firstSnapshot) {
      firstSnapshot = false;
      transactions = remoteTransactions || [];
      cloudReady = true;
      showApp(user);
      render();
      return;
    }

    const nextTransactions = remoteTransactions || [];
    if (sameRecords(transactions, nextTransactions)) return;
    transactions = nextTransactions;
    render();
  }, error => {
    cloudReady = false;
    console.error('Không thể đồng bộ Firebase Realtime Database:', error);
    const message = error.code === 'PERMISSION_DENIED'
      ? 'Đã đăng nhập nhưng Firebase từ chối quyền đọc dữ liệu. Kiểm tra Realtime Database Rules đã Publish và cho phép người dùng đăng nhập.'
      : 'Đã đăng nhập nhưng không thể đồng bộ dữ liệu Firebase. Kiểm tra kết nối, URL database và thử tải lại trang.';
    toast(message);
  });
}

document.addEventListener('click', event => {
  const duplicate = event.target.closest('[data-duplicate]');
  const edit = event.target.closest('[data-edit]');
  const editGold = event.target.closest('[data-edit-gold]');
  const editGoldMonth = event.target.closest('[data-edit-gold-month]');
  const del = event.target.closest('[data-delete]');
  const deleteGold = event.target.closest('[data-delete-gold]');
  if (duplicate) {
    const transaction = transactions.find(item => item.id === duplicate.dataset.duplicate);
    if (transaction) openModal(transaction, true);
  }
  if (edit) {
    const transaction = transactions.find(item => item.id === edit.dataset.edit);
    if (transaction) openModal(transaction);
  }
  if (del) deleteTransaction(del.dataset.delete);
  if (editGoldMonth) {
    if (!goldCloudReady) {
      toast('Đang tải dữ liệu quỹ vàng. Vui lòng thử lại sau.');
      return;
    }
    const month = editGoldMonth.dataset.editGoldMonth;
    const monthTransactions = goldPurchases.filter(purchase => purchase.date.slice(0, 7) === month);
    if (!monthTransactions.length) return;
    let purchase = monthTransactions[0];
    if (monthTransactions.length > 1) {
      const options = monthTransactions.map((item, index) => {
        const type = item.type === 'withdrawal' ? 'Lấy ra' : 'Mua';
        const note = item.note ? ` — ${item.note}` : '';
        return `${index + 1}. ${type} ${Number(item.quantity).toLocaleString('vi-VN')} chỉ (${item.date.split('-').reverse().join('/')})${note}`;
      }).join('\n');
      const choice = prompt(`Chọn giao dịch cần sửa trong tháng ${Number(month.slice(5))}/${month.slice(0, 4)}:\n${options}`);
      if (choice === null) return;
      const index = Number(choice) - 1;
      if (!Number.isInteger(index) || index < 0 || index >= monthTransactions.length) {
        toast('Lựa chọn giao dịch không hợp lệ.');
        return;
      }
      purchase = monthTransactions[index];
    }
    startEditingGoldPurchase(purchase);
    return;
  }
  if (editGold) {
    if (!goldCloudReady) {
      toast('Đang tải dữ liệu quỹ vàng. Vui lòng thử lại sau.');
      return;
    }
    const purchase = goldPurchases.find(item => item.id === editGold.dataset.editGold);
    if (!purchase) return;
    startEditingGoldPurchase(purchase);
    return;
  }
  if (deleteGold) {
    if (!goldCloudReady) {
      toast('Đang tải dữ liệu quỹ vàng. Vui lòng thử lại sau.');
      return;
    }
    const purchase = goldPurchases.find(item => item.id === deleteGold.dataset.deleteGold);
    const typeLabel = purchase?.type === 'withdrawal' ? 'lấy ra' : 'mua';
    if (purchase && confirm(`Xóa giao dịch ${typeLabel} ${Number(purchase.quantity).toLocaleString('vi-VN')} chỉ vàng?`)) {
      goldPurchases = goldPurchases.filter(item => item.id !== purchase.id);
      if (editingGoldPurchaseId === purchase.id) resetGoldPurchaseForm();
      void persistGoldPurchases('Đã xóa giao dịch vàng');
    }
  }
});

$('goldContributionContent').addEventListener('click', event => {
  const add = event.target.closest('[data-add-contribution]');
  const remove = event.target.closest('[data-delete-contribution]');
  const adjust = event.target.closest('[data-add-contribution-adjustment]');
  if (!add && !remove && !adjust) return;
  if (!goldContributionsCloudReady) {
    toast('Đang tải danh sách tích góp. Vui lòng thử lại sau.');
    return;
  }
  if (adjust) {
    openGoldAdjustment(adjust.dataset.addContributionAdjustment);
    return;
  }
  if (add) {
    const month = add.dataset.addContribution;
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) return;
    const entries = goldContributions.filter(item => (item.month || item.id.slice(0, 7)) === month);
    const nextOrder = entries.reduce((max, item) => Math.max(max, Number(item.order) || 0), 0) + 1;
    const id = `${month}-${crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`}`;
    const contribution = createGoldContribution(month, id, nextOrder);
    goldContributions = [...goldContributions, contribution];
    void persistGoldContribution(contribution);
    return;
  }

  const id = remove.dataset.deleteContribution;
  const contribution = goldContributions.find(item => item.id === id);
  if (!contribution || !confirm(`Xóa đợt tích góp tháng ${contribution.month || contribution.id.slice(0, 7)}?`)) return;
  goldContributions = goldContributions.filter(item => item.id !== id);
  renderGoldFund(goldPurchases, goldContributions, goldContributionsCloudReady);
  removeGoldContribution(id).catch(error => {
    console.error('Không thể xóa đợt tích góp khỏi Firebase:', error);
    toast('Không thể xóa đợt tích góp khỏi Firebase. Kiểm tra kết nối và quyền database.');
  });
});

$('goldMergeMonths').addEventListener('click', openGoldMergeModal);
$('goldUngroupMonths').addEventListener('click', openGoldUngroupModal);
$('goldMergeForm').addEventListener('submit', event => {
  event.preventDefault();
  if (!mergedContributionGroupsCloudReady) {
    toast('Đang đồng bộ nhóm đợt. Vui lòng thử lại sau giây lát.');
    return;
  }
  const selectedEntries = [...$('goldMergeMonthOptions').querySelectorAll('[data-merge-entry]:checked')]
    .map(input => input.value);
  if (selectedEntries.length < 2) {
    toast('Chọn ít nhất hai đợt tích góp để gộp.');
    return;
  }
  try {
    const previousGroups = getMergedContributionMonthGroups();
    const groups = [...previousGroups, selectedEntries];
    saveMergedContributionMonthGroups(groups);
    const savedGroups = getMergedContributionMonthGroups();
    refreshGoldMergeButtons();
    closeGoldMergeModal();
    renderGoldFund(goldPurchases, goldContributions, goldContributionsCloudReady);
    syncMergedContributionMonthGroups(savedGroups, previousGroups);
  } catch (error) {
    console.error('Không thể gộp các đợt tích góp:', error);
    toast(error.message || 'Không thể gộp các đợt đã chọn.');
  }
});

$('goldUngroupForm').addEventListener('submit', event => {
  event.preventDefault();
  if (!mergedContributionGroupsCloudReady) {
    toast('Đang đồng bộ nhóm đợt. Vui lòng thử lại sau giây lát.');
    return;
  }
  const selectedGroup = $('goldUngroupGroupOptions').querySelector('[name="goldUngroupGroup"]:checked')?.value;
  if (!selectedGroup) {
    toast('Chọn nhóm đợt cần bỏ gộp.');
    return;
  }
  const groups = getMergedContributionMonthGroups();
  const remainingGroups = groups.filter(group => JSON.stringify(group) !== selectedGroup);
  if (remainingGroups.length === groups.length) {
    closeGoldUngroupModal();
    refreshGoldMergeButtons();
    toast('Không tìm thấy nhóm đợt cần bỏ gộp.');
    return;
  }
  try {
    saveMergedContributionMonthGroups(remainingGroups);
    refreshGoldMergeButtons();
    closeGoldUngroupModal();
    renderGoldFund(goldPurchases, goldContributions, goldContributionsCloudReady);
    syncMergedContributionMonthGroups(remainingGroups, groups);
  } catch (error) {
    console.error('Không thể bỏ gộp các đợt:', error);
    toast(error.message || 'Không thể bỏ gộp các đợt.');
  }
});

$('goldAdjustmentHistory').addEventListener('click', event => {
  const edit = event.target.closest('[data-edit-contribution-adjustment]');
  const remove = event.target.closest('[data-delete-contribution-adjustment]');
  if (!edit && !remove) return;
  if (!goldContributionsCloudReady) {
    toast('Đang tải danh sách tích góp. Vui lòng thử lại sau.');
    return;
  }
  const button = edit || remove;
  const contributionId = edit ? edit.dataset.editContributionAdjustment : remove.dataset.deleteContributionAdjustment;
  const contribution = goldContributions.find(item => item.id === contributionId);
  const adjustmentId = button.dataset.adjustmentId;
  const adjustments = Array.isArray(contribution?.adjustments) ? contribution.adjustments : [];
  const adjustment = adjustments.find(item => item.id === adjustmentId);
  if (!contribution || !adjustment) return;
  if (edit) {
    openGoldAdjustment(contribution.id, adjustmentId);
    return;
  }
  const action = adjustment.type === 'subtract' ? 'trừ' : 'cộng';
  if (!confirm(`Xóa khoản ${action} ${new Intl.NumberFormat('vi-VN').format(adjustment.amount)} ₫ khỏi đợt tích góp?`)) return;
  const updatedContribution = {
    ...contribution,
    adjustments: contribution.adjustments.filter(item => item.id !== adjustmentId)
  };
  goldContributions = goldContributions.map(item => item.id === contribution.id ? updatedContribution : item);
  void persistGoldContribution(updatedContribution);
});

goldContributionColumnPicker.addEventListener('change', async event => {
  const input = event.target.closest('[data-contribution-column-toggle]');
  if (!input) return;
  const previousColumns = getVisibleContributionColumns();
  if (!householdSettingsCloudReady) {
    input.checked = previousColumns.has(input.dataset.contributionColumnToggle);
    toast('Cài đặt Firebase chưa sẵn sàng; vui lòng thử lại sau.');
    return;
  }
  const selectedColumns = [...goldContributionColumnPicker.querySelectorAll('[data-contribution-column-toggle]:checked')]
    .map(checkbox => checkbox.dataset.contributionColumnToggle);
  try {
    saveVisibleContributionColumns(selectedColumns);
    renderGoldFund(goldPurchases, goldContributions, goldContributionsCloudReady);
    const saved = await persistHouseholdSettings({ visibleContributionColumns: selectedColumns });
    if (!saved) {
      saveVisibleContributionColumns([...previousColumns].filter(key => key !== 'month' && key !== 'actions'));
      goldContributionColumnPicker.querySelectorAll('[data-contribution-column-toggle]').forEach(checkbox => {
        checkbox.checked = previousColumns.has(checkbox.dataset.contributionColumnToggle);
      });
      renderGoldFund(goldPurchases, goldContributions, goldContributionsCloudReady);
    }
  } catch (error) {
    console.error('Không thể lưu tùy chọn cột tích góp:', error);
    input.checked = previousColumns.has(input.dataset.contributionColumnToggle);
    toast('Không thể cập nhật tùy chọn cột.');
  }
});

$('goldContributionContent').addEventListener('change', event => {
  const input = event.target.closest('[data-contribution]');
  if (!input) return;
  if (!goldContributionsCloudReady) {
    toast('Đang tải danh sách tích góp. Vui lòng thử lại sau.');
    renderGoldFund(goldPurchases, goldContributions, false);
    return;
  }
  const { month, contribution: field, contributionId: id, mergedGroup } = input.dataset;
  if (mergedGroup) {
    let groupTokens;
    try {
      groupTokens = JSON.parse(mergedGroup);
    } catch (error) {
      console.error('Nhóm đợt tích góp không hợp lệ:', error);
      toast('Không thể cập nhật nhóm đợt không hợp lệ.');
      return;
    }
    if (!Array.isArray(groupTokens) || groupTokens.length < 2) return;
    if (field !== 'purchaseDate' && field !== 'status') return;
    const monthGroup = groupTokens.every(groupToken => /^\d{4}-(0[1-9]|1[0-2])$/.test(groupToken));
    const entryGroup = groupTokens.every(groupToken => groupToken.startsWith('entry:') && groupToken.length > 'entry:'.length);
    if (!monthGroup && !entryGroup) return;
    const groupContributions = monthGroup
      ? groupTokens.flatMap(groupMonth => {
        const entries = goldContributions.filter(item =>
          typeof item.id === 'string' &&
          (item.month || item.id.slice(0, 7)) === groupMonth
        );
        return entries.length ? entries : [createGoldContribution(groupMonth)];
      })
      : groupTokens.map(groupToken => goldContributions.find(item => item.id === groupToken.slice('entry:'.length)));
    if (groupContributions.some(contribution => !contribution)) {
      toast('Một đợt trong nhóm không còn tồn tại. Hãy bỏ gộp rồi tạo nhóm mới.');
      return;
    }
    if (field === 'status') {
      if (!['CHƯA MUA', 'ĐÃ GÓP', 'ĐÃ MUA'].includes(input.value)) return;
      if (input.value === 'ĐÃ MUA' && groupContributions.some(item => !item.purchaseDate)) {
        toast('Nhập ngày mua trước khi chọn trạng thái ĐÃ MUA.');
        renderGoldFund(goldPurchases, goldContributions, true);
        return;
      }
    } else {
      if (input.value && input.value > dateKey(new Date())) {
        toast('Ngày mua không thể ở tương lai.');
        renderGoldFund(goldPurchases, goldContributions, true);
        return;
      }
      if (!input.value && groupContributions.some(item => item.status === 'ĐÃ MUA')) {
        toast('Đổi trạng thái khỏi ĐÃ MUA trước khi xóa ngày mua.');
        renderGoldFund(goldPurchases, goldContributions, true);
        return;
      }
    }

    const updatedContributions = groupContributions.map(item => ({ ...item, [field]: input.value }));
    const existingIds = new Set(goldContributions.map(item => item.id));
    const updatesById = new Map(updatedContributions.map(item => [item.id, item]));
    goldContributions = [
      ...goldContributions.map(item => updatesById.get(item.id) || item),
      ...updatedContributions.filter(item => !existingIds.has(item.id))
    ];
    void persistGoldContributions(updatedContributions);
    return;
  }
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) return;
  const amountFields = [
    'thanhHoaKpi', 'thanhHoaSalary',
    'ngocYenKpi', 'ngocYenSalary',
    'fund', 'pig', 'extra', 'debt'
  ];
  if (!amountFields.includes(field) && field !== 'purchaseDate' && field !== 'status') return;
  const current = goldContributions.find(item => item.id === id);
  const contribution = current ? { ...current } : createGoldContribution(month, id);

  if (field === 'status') {
    if (!['CHƯA MUA', 'ĐÃ GÓP', 'ĐÃ MUA'].includes(input.value)) return;
    if (input.value === 'ĐÃ MUA' && !contribution.purchaseDate) {
      toast('Nhập ngày mua trước khi chọn trạng thái ĐÃ MUA.');
      renderGoldFund(goldPurchases, goldContributions, true);
      return;
    }
    contribution.status = input.value;
  } else if (field === 'purchaseDate') {
    if (input.value && input.value > dateKey(new Date())) {
      toast('Ngày mua không thể ở tương lai.');
      renderGoldFund(goldPurchases, goldContributions, true);
      return;
    }
    if (!input.value && contribution.status === 'ĐÃ MUA') {
      toast('Đổi trạng thái khỏi ĐÃ MUA trước khi xóa ngày mua.');
      renderGoldFund(goldPurchases, goldContributions, true);
      return;
    }
    contribution.purchaseDate = input.value;
  } else {
    const digits = input.value.replace(/\D/g, '');
    const amount = digits ? Number(digits) : 0;
    if (!Number.isSafeInteger(amount)) {
      toast('Số tiền vượt quá giới hạn cho phép.');
      renderGoldFund(goldPurchases, goldContributions, true);
      return;
    }
    contribution[field] = amount;
    if (['thanhHoaKpi', 'thanhHoaSalary', 'ngocYenKpi', 'ngocYenSalary'].includes(field)) {
      contribution.cash = 0;
    }
  }

  if (current) {
    goldContributions = goldContributions.map(item => item.id === id ? contribution : item);
  } else {
    goldContributions = [...goldContributions, contribution];
  }
  void persistGoldContribution(contribution);
});

$('goldAdjustmentForm').addEventListener('submit', event => {
  event.preventDefault();
  if (!goldContributionsCloudReady) {
    toast('Đang tải danh sách tích góp. Vui lòng thử lại sau.');
    return;
  }
  const contributionId = $('goldAdjustmentContributionId').value;
  const adjustmentId = $('goldAdjustmentId').value;
  const type = $('goldAdjustmentType').value;
  const date = $('goldAdjustmentDate').value;
  const amount = Number($('goldAdjustmentAmount').value);
  const note = $('goldAdjustmentNote').value.trim();
  const today = dateKey(new Date());
  if (!['add', 'subtract'].includes(type)) {
    toast('Loại điều chỉnh không hợp lệ.');
    return;
  }
  if (!date || date > today || dateKey(new Date(`${date}T12:00:00`)) !== date) {
    toast('Ngày điều chỉnh không hợp lệ hoặc ở tương lai.');
    return;
  }
  if (!Number.isSafeInteger(amount) || amount < 1) {
    toast('Số tiền điều chỉnh phải là số nguyên dương.');
    return;
  }
  if (!note || note.length > 200) {
    toast('Nhập ghi chú điều chỉnh (tối đa 200 ký tự).');
    return;
  }
  const current = goldContributions.find(item => item.id === contributionId);
  const month = current?.month || contributionId.slice(0, 7);
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month) || (!current && contributionId !== month)) {
    toast('Không tìm thấy đợt tích góp để điều chỉnh.');
    return;
  }
  const contribution = current
    ? { ...current }
    : {
      id: contributionId,
      month,
      order: 1,
      thanhHoaKpi: 0,
      thanhHoaSalary: 0,
      ngocYenKpi: 0,
      ngocYenSalary: 0,
      cash: 0,
      fund: 0,
      pig: 0,
      extra: 0,
      debt: 0,
      purchaseDate: '',
      status: 'CHƯA MUA'
    };
  const adjustments = Array.isArray(contribution.adjustments) ? [...contribution.adjustments] : [];
  const adjustment = {
    id: adjustmentId || (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`),
    type,
    amount,
    date,
    note
  };
  if (adjustmentId) {
    const index = adjustments.findIndex(item => item.id === adjustmentId);
    if (index < 0) {
      toast('Không tìm thấy khoản điều chỉnh cần sửa.');
      return;
    }
    adjustments[index] = adjustment;
  } else {
    adjustments.push(adjustment);
  }
  contribution.adjustments = adjustments;
  if (current) {
    goldContributions = goldContributions.map(item => item.id === contributionId ? contribution : item);
  } else {
    goldContributions = [...goldContributions, contribution];
  }
  closeGoldAdjustment();
  void persistGoldContribution(contribution);
});

$('loginForm').addEventListener('submit', async event => {
  event.preventDefault();
  const button = $('loginButton');
  button.disabled = true;
  showAuthError('');
  showAuthNotice('');
  try {
    await login($('loginEmail').value.trim(), $('loginPassword').value);
  } catch (error) {
    console.error('Đăng nhập Firebase thất bại:', error);
    const messages = {
      'auth/configuration-not-found': 'Firebase Authentication chưa bật phương thức Email/Password. Bật phương thức này trong Firebase Console rồi thử lại.',
      'auth/invalid-credential': 'Email hoặc mật khẩu không đúng.',
      'auth/invalid-email': 'Email không hợp lệ.',
      'auth/too-many-requests': 'Đăng nhập tạm bị khóa do thử quá nhiều lần. Hãy thử lại sau.',
      'auth/network-request-failed': 'Không kết nối được Firebase. Kiểm tra mạng rồi thử lại.'
    };
    showAuthError(messages[error.code] || 'Đăng nhập thất bại. Kiểm tra tài khoản và cấu hình Firebase.');
  } finally {
    button.disabled = false;
  }
});

$('googleLoginButton').addEventListener('click', () => {
  const button = $('googleLoginButton');
  let loginAttempt;
  try {
    loginAttempt = loginWithGoogle();
  } catch (error) {
    console.error('Đăng nhập Firebase bằng Google thất bại:', error);
    showAuthError(googleAuthErrorMessage(error));
    return;
  }
  button.disabled = true;
  showAuthError('');
  showAuthNotice('');
  loginAttempt
    .catch(error => {
      console.error('Đăng nhập Firebase bằng Google thất bại:', error);
      if (error.code === 'auth/popup-blocked') {
        return loginWithGoogleRedirect().catch(redirectError => {
          console.error('Không thể chuyển sang đăng nhập Google bằng chuyển hướng:', redirectError);
          showAuthError(googleAuthErrorMessage(redirectError));
        });
      }
      showAuthError(googleAuthErrorMessage(error));
    })
    .finally(() => {
      button.disabled = false;
    });
});

$('forgotPasswordButton').addEventListener('click', () => {
  $('resetEmail').value = $('loginEmail').value.trim();
  showAuthError('');
  showAuthNotice('');
  $('resetPasswordError').hidden = true;
  $('resetPasswordNotice').hidden = true;
  $('loginView').hidden = true;
  $('forgotPasswordView').hidden = false;
  $('resetEmail').focus();
});

$('backToLoginButton').addEventListener('click', () => {
  $('forgotPasswordView').hidden = true;
  $('loginView').hidden = false;
  $('resetPasswordError').hidden = true;
  $('resetPasswordNotice').hidden = true;
  $('loginEmail').focus();
});

$('resetPasswordForm').addEventListener('submit', async event => {
  event.preventDefault();
  const email = $('resetEmail').value.trim();
  const button = $('sendResetEmailButton');
  $('resetPasswordError').textContent = '';
  $('resetPasswordError').hidden = true;
  $('resetPasswordNotice').textContent = '';
  $('resetPasswordNotice').hidden = true;
  button.disabled = true;
  try {
    await sendPasswordReset(email);
    $('resetPasswordNotice').textContent = 'Nếu email này đã đăng ký, Firebase sẽ gửi liên kết đặt lại mật khẩu. Hãy kiểm tra hộp thư và thư rác.';
    $('resetPasswordNotice').hidden = false;
  } catch (error) {
    console.error('Không thể gửi email đặt lại mật khẩu Firebase:', error);
    const messages = {
      'auth/invalid-email': 'Email không hợp lệ.',
      'auth/too-many-requests': 'Đã yêu cầu quá nhiều lần. Vui lòng thử lại sau.',
      'auth/network-request-failed': 'Không kết nối được Firebase. Kiểm tra mạng rồi thử lại.',
      'auth/operation-not-allowed': 'Firebase Authentication chưa bật chức năng đặt lại mật khẩu.',
      'auth/unauthorized-continue-uri': 'Tên miền ứng dụng chưa được cho phép trong Firebase Authentication.',
      'auth/invalid-continue-uri': 'Đường dẫn đặt lại mật khẩu trong Firebase chưa hợp lệ.'
    };
    $('resetPasswordError').textContent = messages[error.code] || 'Không thể gửi email đặt lại mật khẩu. Vui lòng thử lại.';
    $('resetPasswordError').hidden = false;
  } finally {
    button.disabled = false;
  }
});

$('signOutBtn').addEventListener('click', async () => {
  try {
    await logout();
  } catch (error) {
    console.error('Đăng xuất Firebase thất bại:', error);
    toast('Đăng xuất không thành công. Vui lòng thử lại.');
  }
});

$('closeModal').onclick = $('cancelModal').onclick = closeModal;
$('addBtn').onclick = () => openModal();
$('modalBackdrop').addEventListener('click', event => {
  if (event.target === $('modalBackdrop')) closeModal();
});
$('txType').addEventListener('change', () => fillCategories());

function updateDebtPaymentBalance() {
  const day = $('debtPaymentDate').value;
  const balance = day ? getDailyLimitDebtBalance(transactions, day) : 0;
  $('debtPaymentBalance').textContent = `Nợ còn lại tính đến ngày ${day ? day.split('-').reverse().join('/') : 'đã chọn'}: ${new Intl.NumberFormat('vi-VN').format(balance)} ₫`;
  $('debtPaymentAmount').max = String(balance);
  $('fillDebtPaymentAmount').disabled = balance < 1;
  $('debtPaymentError').hidden = true;
  return balance;
}

$('reportDebtPaymentBtn').addEventListener('click', () => {
  $('debtPaymentForm').reset();
  $('debtPaymentDate').value = dateKey(new Date());
  $('debtPaymentError').hidden = true;
  updateDebtPaymentBalance();
  $('debtPaymentBackdrop').classList.add('show');
});
function closeDebtPaymentModal() {
  $('debtPaymentBackdrop').classList.remove('show');
}
$('closeDebtPaymentModal').addEventListener('click', closeDebtPaymentModal);
$('cancelDebtPayment').addEventListener('click', closeDebtPaymentModal);
$('debtPaymentBackdrop').addEventListener('click', event => {
  if (event.target === $('debtPaymentBackdrop')) closeDebtPaymentModal();
});
$('debtPaymentDate').addEventListener('change', updateDebtPaymentBalance);
$('fillDebtPaymentAmount').addEventListener('click', () => {
  $('debtPaymentAmount').value = updateDebtPaymentBalance();
});
$('debtPaymentForm').addEventListener('submit', event => {
  event.preventDefault();
  const date = $('debtPaymentDate').value;
  const amount = Number($('debtPaymentAmount').value);
  const balance = updateDebtPaymentBalance();
  if (!Number.isSafeInteger(amount) || amount < 1) {
    $('debtPaymentError').textContent = 'Vui lòng nhập số tiền thanh toán hợp lệ.';
    $('debtPaymentError').hidden = false;
    return;
  }
  if (amount > balance) {
    $('debtPaymentError').textContent = `Số tiền thanh toán không thể lớn hơn số nợ ${new Intl.NumberFormat('vi-VN').format(balance)} ₫ tính đến ngày đã chọn.`;
    $('debtPaymentError').hidden = false;
    return;
  }
  transactions.push({
    id: crypto.randomUUID ? crypto.randomUUID() : String(Date.now()),
    type: 'debtPayment',
    date: `${date}T12:00`,
    title: 'Thanh toán nợ hạn mức',
    amount,
    category: 'Xóa nợ',
    person: 'Chồng',
    fund: 'Tiền chung',
    note: $('debtPaymentNote').value.trim(),
    details: ''
  });
  closeDebtPaymentModal();
  void persist('Đã ghi nhận thanh toán nợ');
});

$('transactionForm').addEventListener('submit', event => {
  event.preventDefault();
  const id = $('txId').value || (crypto.randomUUID ? crypto.randomUUID() : String(Date.now()));
  const transaction = {
    id,
    type: $('txType').value,
    date: $('txDate').value,
    title: $('txTitle').value.trim(),
    amount: Number($('txAmount').value),
    category: $('txCategory').value,
    person: $('txPerson').value,
    fund: $('txFund').value,
    note: '',
    details: $('txDetails').value.trim()
  };
  if (!transaction.title || !transaction.amount || transaction.amount < 1) return;
  const index = transactions.findIndex(item => item.id === id);
  if (index >= 0) transactions[index] = transaction;
  else transactions.push(transaction);
  closeModal();
  void persist(index >= 0 ? 'Đã cập nhật giao dịch' : 'Đã thêm giao dịch');
});

$('reportMonth').value = currentMonth;
$('reportMonth').addEventListener('change', render);
$('goldPurchaseDate').value = dateKey(new Date());
$('goldPurchaseDate').max = dateKey(new Date());
$('goldPurchaseToggle').addEventListener('click', () => {
  if (editingGoldPurchaseId) return;
  $('goldPurchaseDate').value = dateKey(new Date());
  $('goldTransactionTitle').textContent = 'Ghi nhận giao dịch vàng';
  $('goldTransactionBackdrop').classList.add('show');
  $('goldPurchaseQuantity').focus();
});
$('goldPurchaseForm').addEventListener('submit', event => {
  event.preventDefault();
  if (!goldCloudReady) {
    toast('Đang tải dữ liệu quỹ vàng. Vui lòng thử lại sau.');
    return;
  }
  const date = $('goldPurchaseDate').value;
  if (!date || date > dateKey(new Date())) {
    toast('Ngày giao dịch vàng không thể ở tương lai.');
    return;
  }
  const quantity = Number($('goldPurchaseQuantity').value);
  if (!Number.isFinite(quantity) || quantity <= 0) {
    toast('Vui lòng nhập số lượng vàng lớn hơn 0.');
    return;
  }
  const type = $('goldTransactionType').value;
  const purchase = {
    id: editingGoldPurchaseId || (crypto.randomUUID ? crypto.randomUUID() : String(Date.now())),
    date,
    quantity,
    type,
    note: $('goldPurchaseNote').value.trim()
  };
  if (editingGoldPurchaseId) {
    goldPurchases = goldPurchases.map(item => item.id === editingGoldPurchaseId ? purchase : item);
    editingGoldPurchaseId = null;
    resetGoldPurchaseForm();
    void persistGoldPurchases('Đã cập nhật giao dịch vàng');
    return;
  }
  goldPurchases.push(purchase);
  resetGoldPurchaseForm();
  void persistGoldPurchases(type === 'withdrawal' ? 'Đã ghi nhận lấy vàng ra' : 'Đã ghi nhận mua vàng');
});
function resetGoldPurchaseForm() {
  editingGoldPurchaseId = null;
  $('goldPurchaseForm').reset();
  $('goldPurchaseDate').value = dateKey(new Date());
  $('goldTransactionType').value = 'purchase';
  $('goldPurchaseSubmit').textContent = 'Lưu giao dịch';
  $('goldTransactionTitle').textContent = 'Ghi nhận giao dịch vàng';
  $('goldTransactionBackdrop').classList.remove('show');
  $('goldPurchaseToggle').focus();
}

function startEditingGoldPurchase(purchase) {
  editingGoldPurchaseId = purchase.id;
  $('goldPurchaseDate').value = purchase.date;
  $('goldTransactionType').value = purchase.type === 'withdrawal' ? 'withdrawal' : 'purchase';
  $('goldPurchaseQuantity').value = purchase.quantity;
  $('goldPurchaseNote').value = purchase.note || '';
  $('goldPurchaseSubmit').textContent = 'Lưu thay đổi';
  $('goldTransactionTitle').textContent = 'Sửa giao dịch vàng';
  $('goldTransactionBackdrop').classList.add('show');
  $('goldPurchaseQuantity').focus();
}

$('goldPurchaseCancelEdit').addEventListener('click', resetGoldPurchaseForm);
$('closeGoldTransactionModal').addEventListener('click', resetGoldPurchaseForm);
$('goldTransactionBackdrop').addEventListener('click', event => {
  if (event.target === $('goldTransactionBackdrop')) resetGoldPurchaseForm();
});
$('cancelGoldAdjustment').addEventListener('click', closeGoldAdjustment);
$('closeGoldAdjustmentModal').addEventListener('click', closeGoldAdjustment);
$('goldAdjustmentBackdrop').addEventListener('click', event => {
  if (event.target === $('goldAdjustmentBackdrop')) closeGoldAdjustment();
});
$('cancelGoldMerge').addEventListener('click', closeGoldMergeModal);
$('closeGoldMergeModal').addEventListener('click', closeGoldMergeModal);
$('goldMergeBackdrop').addEventListener('click', event => {
  if (event.target === $('goldMergeBackdrop')) closeGoldMergeModal();
});
$('cancelGoldUngroup').addEventListener('click', closeGoldUngroupModal);
$('closeGoldUngroupModal').addEventListener('click', closeGoldUngroupModal);
$('goldUngroupBackdrop').addEventListener('click', event => {
  if (event.target === $('goldUngroupBackdrop')) closeGoldUngroupModal();
});
function closeSettingsModal() {
  $('settingsBackdrop').classList.remove('show');
  $('settingsShortcut').setAttribute('aria-expanded', 'false');
  $('settingsShortcut').focus();
}
$('closeSettingsModal').addEventListener('click', closeSettingsModal);
$('settingsBackdrop').addEventListener('click', event => {
  if (event.target === $('settingsBackdrop')) closeSettingsModal();
});
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && $('settingsBackdrop').classList.contains('show')) {
    closeSettingsModal();
  }
  if (event.key === 'Escape' && $('goldTransactionBackdrop').classList.contains('show')) {
    resetGoldPurchaseForm();
  }
  if (event.key === 'Escape' && $('goldAdjustmentBackdrop').classList.contains('show')) {
    closeGoldAdjustment();
  }
  if (event.key === 'Escape' && $('goldMergeBackdrop').classList.contains('show')) {
    closeGoldMergeModal();
  }
  if (event.key === 'Escape' && $('goldUngroupBackdrop').classList.contains('show')) {
    closeGoldUngroupModal();
  }
  if (event.key === 'Escape' && $('giftModalBackdrop').classList.contains('show')) {
    closeGiftForm();
  }
  if (event.key === 'Escape' && $('giftDrawingBackdrop').classList.contains('show')) {
    closeGiftDrawing();
  }
});

$('exportReportBtn').addEventListener('click', () => {
  try {
    exportMonthlyReport(getFilteredTransactions(transactions), $('reportMonth').value);
    toast('Đã xuất báo cáo tháng ra Excel.');
  } catch (error) {
    console.error('Không thể xuất báo cáo tháng ra Excel:', error);
    toast(error.message || 'Xuất Excel thất bại.');
  }
});
function chooseExcelFile() {
  $('excelFileInput').click();
}
$('importReportBtn').addEventListener('click', chooseExcelFile);
$('excelFileInput').addEventListener('change', async event => {
  const file = event.target.files[0];
  if (!file) return;
  try {
    const importedTransactions = await readTransactionsFile(file);
    const existingIds = new Set(transactions.map(transaction => transaction.id));
    const seenIds = new Set();
    const additions = importedTransactions.filter(transaction => {
      if (existingIds.has(transaction.id) || seenIds.has(transaction.id)) return false;
      seenIds.add(transaction.id);
      return true;
    });
    if (!additions.length) {
      toast(`Không có giao dịch mới; đã bỏ qua ${importedTransactions.length} giao dịch trùng ID.`);
      return;
    }
    transactions = [...transactions, ...additions];
    void persist(`Đã nhập ${additions.length} giao dịch; bỏ qua ${importedTransactions.length - additions.length} giao dịch trùng ID.`);
  } catch (error) {
    console.error('Không thể nhập giao dịch từ file Excel:', error);
    toast(error.message || 'Nhập Excel thất bại.');
  } finally {
    event.target.value = '';
  }
});
$('saveSettings').onclick = async () => {
  if (!householdSettingsCloudReady) {
    toast('Cài đặt Firebase chưa sẵn sàng; vui lòng thử lại sau.');
    return;
  }
  const previousName = $('brandName').textContent || 'Gia Đình';
  const name = $('familyName').value.trim() || 'Gia Đình';
  if (await persistHouseholdSettings({ familyName: name })) {
    $('familyName').value = name;
    $('brandName').textContent = name;
    toast('Đã lưu tên sổ lên Firebase');
  } else {
    $('familyName').value = previousName;
  }
};
$('familyName').value = 'Gia Đình';
$('brandName').textContent = 'Gia Đình';

$('manageFunds').onclick = () => {
  const name = prompt('Nhập tên nguồn tiền mới:');
  if (name?.trim()) {
    const select = $('txFund');
    if (![...select.options].some(option => option.value === name.trim())) select.add(new Option(name.trim(), name.trim()));
    toast('Đã thêm nguồn tiền vào biểu mẫu');
  }
};

document.addEventListener('click', event => {
  const close = event.target.closest('[data-gift-modal-close]');
  if (close || event.target === $('closeGiftModal') || event.target === $('giftModalBackdrop')) {
    closeGiftForm();
    return;
  }

  const editEntry = event.target.closest('[data-gift-entry-edit]');
  const deleteEntry = event.target.closest('[data-gift-entry-delete]');
  const duplicateEntry = event.target.closest('[data-gift-entry-duplicate]');
  const editProduct = event.target.closest('[data-gift-product-edit]');
  const deleteProduct = event.target.closest('[data-gift-product-delete]');
  const duplicateProduct = event.target.closest('[data-gift-product-duplicate]');

  if (duplicateEntry) {
    const list = giftBaskets[0];
    const entry = list?.entries.find(item => item.id === duplicateEntry.dataset.giftEntryDuplicate);
    if (!list || !entry || entry.type !== 'income') return;
    void saveGiftList({
      ...list,
      entries: [...list.entries, { ...entry, id: giftId() }]
    }, 'Đã nhân bản khoản Thu');
    return;
  }
  if (duplicateProduct) {
    const list = giftBaskets[0];
    const product = list?.products.find(item => item.id === duplicateProduct.dataset.giftProductDuplicate);
    if (!list || !product) return;
    void saveGiftList({
      ...list,
      products: [...list.products, { ...product, id: giftId() }]
    }, 'Đã nhân bản sản phẩm');
    return;
  }
  if (editEntry || deleteEntry || editProduct || deleteProduct) {
    const list = giftBaskets[0];
    if (!list) return;
    const isEntry = Boolean(editEntry || deleteEntry);
    const recordId = isEntry
      ? (editEntry ? editEntry.dataset.giftEntryEdit : deleteEntry.dataset.giftEntryDelete)
      : (editProduct ? editProduct.dataset.giftProductEdit : deleteProduct.dataset.giftProductDelete);
    const records = isEntry ? list.entries : list.products;
    const record = records.find(item => item.id === recordId);
    if (!record) return;
    if (editEntry || editProduct) {
      openGiftForm(isEntry ? 'entry' : 'product', record);
      return;
    }
    const label = isEntry ? `khoản Thu "${record.title}"` : `sản phẩm "${record.name}"`;
    if (confirm(`Xóa ${label} khỏi danh sách?`)) {
      const updatedList = {
        ...list,
        [isEntry ? 'entries' : 'products']: records.filter(item => item.id !== recordId)
      };
      void saveGiftList(updatedList, isEntry ? 'Đã xóa khoản Thu' : 'Đã xóa sản phẩm');
    }
  }
});

$('giftAddIncome').addEventListener('click', () => openGiftForm('entry', { type: 'income' }));
$('giftAddProduct').addEventListener('click', () => openGiftForm('product'));
$('giftDrawPlan').addEventListener('click', openGiftDrawing);
$('closeGiftDrawing').addEventListener('click', closeGiftDrawing);
$('cancelGiftDrawing').addEventListener('click', closeGiftDrawing);
$('exportGiftDrawing').addEventListener('click', exportCurrentGiftDrawing);
$('giftDrawingCaption').addEventListener('input', () => {
  giftDrawingTitleDirty = true;
});
$('giftDrawingNotes').addEventListener('input', () => {
  giftDrawingNotesDirty = true;
  updateGiftDrawingTotal();
});
$('giftDrawingBackdrop').addEventListener('click', event => {
  if (event.target === $('giftDrawingBackdrop')) closeGiftDrawing();
});
$('saveGiftDrawing').addEventListener('click', async () => {
  const list = giftBaskets[0];
  if (!list) {
    toast('Danh sách Quà Tết chưa sẵn sàng để lưu sơ đồ.');
    return;
  }
  if (!giftBasketsCloudReady) {
    toast('Firebase chưa sẵn sàng; sơ đồ chưa được lưu. Vui lòng thử lại sau.');
    return;
  }
  const collaborative = giftDrawingEditor.getCollaborativeDrawing({ includeActive: false });
  const drawing = {
    ...collaborative.drawing,
    title: giftDrawingTitleDirty
      ? $('giftDrawingCaption').value.trim()
      : list.drawing?.title || '',
    notes: giftDrawingNotesDirty
      ? $('giftDrawingNotes').value.trim()
      : list.drawing?.notes || ''
  };
  if (!isValidGiftDrawing(drawing)) {
    toast('Sơ đồ vượt giới hạn hỗ trợ. Hãy xóa bớt nét rồi thử lại.');
    return;
  }
  try {
    const savedList = await saveCollaborativeGiftDrawing(list.id, drawing, {
      clearExisting: collaborative.clearExisting,
      removedStrokeIds: collaborative.removedStrokeIds,
      removedMarkerIds: collaborative.removedMarkerIds
    });
    quarantinedGiftDrawings.delete(list.id);
    reportedInvalidGiftDrawings.delete(list.id);
    giftBaskets = [savedList];
    giftBasketsCloudReady = true;
    renderGiftLists(savedList, true);
    toast('Đã lưu sơ đồ Quà Tết.');
    closeGiftDrawing();
  } catch (error) {
    console.error('Không thể lưu sơ đồ Quà Tết khi cộng tác:', error);
    toast(error.code === 'PERMISSION_DENIED'
      ? 'Firebase từ chối quyền ghi sơ đồ Quà Tết. Kiểm tra Database Rules.'
      : 'Lưu sơ đồ Quà Tết thất bại. Kiểm tra kết nối rồi thử lại.');
  }
});
for (const [toggleId, contentId] of [
  ['giftIncomeToggle', 'giftIncomeContent'],
  ['giftProductToggle', 'giftProductContent']
]) {
  $(toggleId).addEventListener('click', event => {
    const toggle = event.currentTarget;
    const content = $(contentId);
    const expanded = toggle.getAttribute('aria-expanded') === 'true';
    toggle.setAttribute('aria-expanded', String(!expanded));
    content.hidden = expanded;
  });
}
$('closeGiftModal').addEventListener('click', closeGiftForm);
$('giftModalBackdrop').addEventListener('click', event => {
  if (event.target === $('giftModalBackdrop')) closeGiftForm();
});
$('giftModalForm').addEventListener('submit', async event => {
  event.preventDefault();
  const values = new FormData(event.currentTarget);
  const formType = values.get('formType');
  const id = String(values.get('id') || giftId());
  const list = giftBaskets[0];
  if (!list) {
    toast('Danh sách Quà Tết chưa sẵn sàng để cập nhật.');
    closeGiftForm();
    return;
  }

  if (formType === 'entry') {
    const amount = Number(values.get('amount'));
    if (!Number.isSafeInteger(amount) || amount < 1) {
      toast('Số tiền giao dịch phải là số nguyên dương.');
      return;
    }
    const entry = {
      id,
      date: String(values.get('date') || ''),
      type: 'income',
      title: String(values.get('title') || '').trim(),
      amount
    };
    const isEdit = list.entries.some(item => item.id === id);
    const entries = isEdit
      ? list.entries.map(item => item.id === id ? entry : item)
      : [...list.entries, entry];
    if (await saveGiftList({ ...list, entries }, isEdit ? 'Đã cập nhật khoản Thu' : 'Đã thêm khoản Thu')) {
      closeGiftForm();
    }
    return;
  }

  if (formType === 'product') {
    const quantity = Number(values.get('quantity'));
    const unitPrice = Number(values.get('unitPrice') || 0);
    if (!Number.isFinite(quantity) || quantity <= 0 || !Number.isSafeInteger(unitPrice) || unitPrice < 0) {
      toast('Vui lòng nhập số lượng hợp lệ và đơn giá là số nguyên không âm.');
      return;
    }
    const existingProduct = list.products.find(item => item.id === id);
    const product = {
      ...(existingProduct || {}),
      id,
      name: String(values.get('name') || '').trim(),
      quantity,
      unit: String(values.get('unit') || '').trim() || 'món',
      unitPrice
    };
    const isEdit = Boolean(existingProduct);
    const products = isEdit
      ? list.products.map(item => item.id === id ? product : item)
      : [...list.products, product];
    if (await saveGiftList({ ...list, products }, isEdit ? 'Đã cập nhật sản phẩm' : 'Đã thêm sản phẩm')) {
      closeGiftForm();
    }
  }
});

function clearData() {
  if (confirm('Bạn chắc chắn muốn xóa toàn bộ giao dịch đã lưu trên Firebase?')) {
    transactions = [];
    void persist('Đã xóa toàn bộ giao dịch');
  }
}
$('clearAll').onclick = clearData;

initNavigation();
completeGoogleRedirect().catch(error => {
  console.error('Đăng nhập Google bằng chuyển hướng thất bại:', error);
  showAuthError(googleAuthErrorMessage(error));
});
observeAuth(user => {
  if (!user) {
    currentAuthUser = null;
    $('giftDrawingBackdrop').classList.remove('show');
    stopGiftDrawingCollaboration();
    stopTransactionListener?.();
    stopTransactionListener = undefined;
    stopGoldPurchaseListener?.();
    stopGoldPurchaseListener = undefined;
    stopGoldContributionListener?.();
    stopGoldContributionListener = undefined;
    stopGiftBasketListener?.();
    stopGiftBasketListener = undefined;
    stopMergedContributionGroupsListener?.();
    stopMergedContributionGroupsListener = undefined;
    stopHouseholdSettingsListener?.();
    stopHouseholdSettingsListener = undefined;
    cloudReady = false;
    goldCloudReady = false;
    goldContributionsCloudReady = false;
    giftBasketsCloudReady = false;
    householdSettingsCloudReady = false;
    mergedContributionGroupsCloudReady = false;
    transactions = [];
    goldPurchases = [];
    goldContributions = [];
    giftBaskets = [];
    quarantinedGiftDrawings.clear();
    reportedInvalidGiftDrawings.clear();
    giftBasketMigrationInProgress = false;
    saveMergedContributionMonthGroups([]);
    applyHouseholdSettings(null);
    setHouseholdSettingsControlsEnabled(false);
    refreshGoldMergeButtons();
    $('goldPurchaseSubmit').disabled = true;
    $('goldPurchaseToggle').disabled = true;
    render();
    $('appShell').hidden = true;
    $('authScreen').hidden = false;
    $('loginPassword').value = '';
    return;
  }
  currentAuthUser = user;
  if ($('giftDrawingBackdrop').classList.contains('show')) startGiftDrawingCollaboration();
  showAuthError('');
  startTransactionSync(user);
}, error => {
  console.error('Không thể kiểm tra trạng thái đăng nhập Firebase:', error);
  showAuthError('Không kết nối được Firebase Authentication. Kiểm tra mạng và thử tải lại trang.');
});
