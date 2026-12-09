const DRAWING_VERSION = 2;
const MAX_STROKES = 300;
const MAX_POINTS = 20000;
const MAX_MARKERS = 100;
const MAX_HISTORY = 100;
const MAX_TITLE_LENGTH = 120;
const MAX_NOTES_LENGTH = 10000;

function isValidPoint(point) {
  return point && Number.isFinite(point.x) && Number.isFinite(point.y)
    && point.x >= 0 && point.x <= 1 && point.y >= 0 && point.y <= 1;
}

export function isValidGiftDrawing(drawing) {
  if (!drawing || typeof drawing !== 'object'
    || ![1, DRAWING_VERSION].includes(drawing.version)
    || !Array.isArray(drawing.strokes)
    || drawing.strokes.length > MAX_STROKES
    || (drawing.version === DRAWING_VERSION && !Array.isArray(drawing.markers))
    || (drawing.markers !== undefined && !Array.isArray(drawing.markers))
    || (drawing.markers?.length || 0) > MAX_MARKERS
    || (drawing.title !== undefined && (typeof drawing.title !== 'string' || drawing.title.length > MAX_TITLE_LENGTH))
    || (drawing.notes !== undefined && (typeof drawing.notes !== 'string' || drawing.notes.length > MAX_NOTES_LENGTH))
    || (drawing.aspect !== undefined && (!Number.isFinite(drawing.aspect) || drawing.aspect < 0.4 || drawing.aspect > 4))) {
    return false;
  }

  let totalPoints = 0;
  const validStrokes = drawing.strokes.every(stroke => {
    if (!stroke || typeof stroke !== 'object' || !/^#[\da-f]{6}$/i.test(stroke.color)
      || !Number.isFinite(stroke.width) || stroke.width < 1 || stroke.width > 12
      || !Array.isArray(stroke.points) || !stroke.points.length) {
      return false;
    }

    totalPoints += stroke.points.length;
    return totalPoints <= MAX_POINTS && stroke.points.every(isValidPoint);
  });
  if (!validStrokes) return false;

  return (drawing.markers || []).every((marker, index) =>
    marker && marker.number === index + 1 && isValidPoint(marker)
  );
}

function cloneStroke(stroke) {
  return {
    color: stroke.color,
    width: stroke.width,
    points: stroke.points.map(point => ({ x: point.x, y: point.y }))
  };
}

function cloneMarkers(markers) {
  return markers.map(marker => ({ ...marker }));
}

function pointSegmentDistance(point, start, end, width, height) {
  const px = point.x * width;
  const py = point.y * height;
  const sx = start.x * width;
  const sy = start.y * height;
  const ex = end.x * width;
  const ey = end.y * height;
  const dx = ex - sx;
  const dy = ey - sy;
  const lengthSquared = dx * dx + dy * dy;
  if (!lengthSquared) return Math.hypot(px - sx, py - sy);
  const projection = Math.max(0, Math.min(1, ((px - sx) * dx + (py - sy) * dy) / lengthSquared));
  return Math.hypot(px - (sx + projection * dx), py - (sy + projection * dy));
}

function straightenPoints(points, width, height) {
  if (points.length <= 2) return points;

  const keep = new Uint8Array(points.length);
  keep[0] = 1;
  keep[points.length - 1] = 1;
  const pending = [[0, points.length - 1]];
  while (pending.length) {
    const [startIndex, endIndex] = pending.pop();
    let farthestIndex = -1;
    let farthestDistance = 4;
    for (let index = startIndex + 1; index < endIndex; index += 1) {
      const distance = pointSegmentDistance(points[index], points[startIndex], points[endIndex], width, height);
      if (distance > farthestDistance) {
        farthestDistance = distance;
        farthestIndex = index;
      }
    }
    if (farthestIndex >= 0) {
      keep[farthestIndex] = 1;
      pending.push([startIndex, farthestIndex], [farthestIndex, endIndex]);
    }
  }
  return points.filter((_, index) => keep[index]);
}

function wrapText(context, text, maxWidth, firstPrefix = '', continuationPrefix = '') {
  const words = text.trim().split(/\s+/).filter(Boolean);
  const lines = [];
  let prefix = firstPrefix;
  let line = prefix;
  words.forEach(word => {
    const candidate = line === prefix ? `${line}${word}` : `${line} ${word}`;
    if (line !== prefix && context.measureText(candidate).width > maxWidth) {
      lines.push(line);
      prefix = continuationPrefix;
      line = `${prefix}${word}`;
    } else {
      line = candidate;
    }
  });
  if (line.trim()) lines.push(line);
  return lines;
}

function getAmountTokens(text) {
  const pattern = /(\d+(?:[.,]\d+)*)(?:\s*(nghìn|ngàn|triệu|đồng|vnd|tr|k|đ|₫))?(?=$|[\s,;:!?)}\]])/giu;
  const tokens = [];
  let match;
  while ((match = pattern.exec(text))) {
    const unit = (match[2] || '').toLowerCase();
    const scale = ['nghìn', 'ngàn', 'k'].includes(unit)
      ? 1000
      : ['tr', 'triệu'].includes(unit) ? 1000000 : 1;
    const separators = (match[1].match(/[.,]/g) || []).length;
    const decimalPart = match[1].match(/[.,](\d+)$/)?.[1];
    const isScaledDecimal = scale > 1 && separators === 1 && decimalPart?.length <= 2;
    const value = Number(isScaledDecimal
      ? match[1].replace(',', '.')
      : match[1].replace(/[.,]/g, ''));
    const amount = Math.round(value * scale);
    if (Number.isSafeInteger(amount) && amount >= 0) {
      tokens.push({
        amount,
        hasUnit: Boolean(unit),
        index: match.index,
        end: pattern.lastIndex
      });
    }
  }
  return tokens;
}

function multiplyByQuantity(amount, text, end) {
  const quantityMatch = /^\s*[x×*]\s*(\d+(?:[.,]\d+)*)/i.exec(text.slice(end));
  if (!quantityMatch) return amount;
  const quantity = Number(quantityMatch[1].replace(/[.,]/g, ''));
  const total = amount * quantity;
  return Number.isSafeInteger(quantity) && quantity > 0 && Number.isSafeInteger(total)
    ? total
    : null;
}

function parseGiftNoteAmount(line) {
  const tokens = getAmountTokens(line);
  const equalsIndex = line.lastIndexOf('=');
  const amountAfterEquals = tokens.filter(token => token.index > equalsIndex).pop();
  if (equalsIndex !== -1 && amountAfterEquals) return amountAfterEquals.amount;

  const pricedToken = tokens.filter(token => token.hasUnit).pop();
  if (pricedToken) return multiplyByQuantity(pricedToken.amount, line, pricedToken.end);

  const colonIndex = line.lastIndexOf(':');
  if (colonIndex === -1) return null;
  const priceText = line.slice(colonIndex + 1);
  const quantityExpression = /(.+?)\s*[x×*]\s*(\d+(?:[.,]\d+)*)\s*$/i.exec(priceText);
  const priceTokens = getAmountTokens(quantityExpression ? quantityExpression[1] : priceText);
  const priceToken = priceTokens.pop();
  if (!priceToken) return null;
  return quantityExpression
    ? multiplyByQuantity(priceToken.amount, `x ${quantityExpression[2]}`, 0)
    : priceToken.amount;
}

export function calculateGiftNotesTotal(notes = '') {
  const lines = String(notes).split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  let total = 0;
  let pricedCount = 0;
  lines.forEach(line => {
    const amount = parseGiftNoteAmount(line);
    if (amount === null || !Number.isSafeInteger(total + amount)) return;
    total += amount;
    pricedCount += 1;
  });
  return {
    total,
    itemCount: lines.length,
    pricedCount,
    unpricedCount: lines.length - pricedCount
  };
}

function drawRoundedRect(context, x, y, width, height, radius) {
  context.beginPath();
  context.moveTo(x + radius, y);
  context.lineTo(x + width - radius, y);
  context.arcTo(x + width, y, x + width, y + radius, radius);
  context.lineTo(x + width, y + height - radius);
  context.arcTo(x + width, y + height, x + width - radius, y + height, radius);
  context.lineTo(x + radius, y + height);
  context.arcTo(x, y + height, x, y + height - radius, radius);
  context.lineTo(x, y + radius);
  context.arcTo(x, y, x + radius, y, radius);
  context.closePath();
}

export function exportGiftDrawingImage(drawing) {
  if (!isValidGiftDrawing(drawing)) {
    throw new Error('Dữ liệu sơ đồ không hợp lệ, không thể xuất hình.');
  }

  const image = document.createElement('canvas');
  const context = image.getContext('2d');
  if (!context) throw new Error('Không thể tạo ảnh sơ đồ Quà Tết.');

  const imageWidth = 1600;
  const margin = 64;
  const gap = 32;
  const diagramWidth = 850;
  const notesWidth = imageWidth - margin * 2 - gap - diagramWidth;
  const contentTop = 160;
  const notePadding = 32;
  const noteTextWidth = notesWidth - notePadding * 2;
  const notes = String(drawing.notes || '').split(/\r?\n/)
    .map(note => note.trim().replace(/^\d+\s*[.)]?\s*/, ''))
    .filter(Boolean);
  const noteTotal = calculateGiftNotesTotal(drawing.notes);

  context.font = '28px Arial, sans-serif';
  const noteLines = notes.flatMap((note, index) =>
    wrapText(context, note, noteTextWidth - context.measureText(`${index + 1}. `).width, `${index + 1}. `, '   ')
  );
  const totalLabel = noteTotal.unpricedCount ? 'Tạm tính' : 'Tổng tiền giỏ quà';
  const totalText = `${totalLabel}: ${new Intl.NumberFormat('vi-VN', {
    style: 'currency',
    currency: 'VND',
    maximumFractionDigits: 0
  }).format(noteTotal.total)}`;
  context.font = '700 28px Arial, sans-serif';
  const totalLines = wrapText(context, totalText, noteTextWidth);
  const totalBlockHeight = totalLines.length * 36 + (noteTotal.unpricedCount ? 46 : 16);
  const contentHeight = Math.max(
    700,
    noteLines.length * 44 + notePadding * 2 + totalBlockHeight + 16
  );
  image.width = imageWidth;
  image.height = contentTop + contentHeight + margin;
  context.fillStyle = '#fff';
  context.fillRect(0, 0, image.width, image.height);
  context.font = '28px Arial, sans-serif';

  const title = drawing.title?.trim() || 'Sơ đồ gói quà';
  let titleFontSize = 48;
  context.font = `700 ${titleFontSize}px Arial, sans-serif`;
  while (titleFontSize > 28 && context.measureText(title).width > imageWidth - margin * 2) {
    titleFontSize -= 1;
    context.font = `700 ${titleFontSize}px Arial, sans-serif`;
  }
  context.fillStyle = '#102b4e';
  context.textBaseline = 'middle';
  context.fillText(title, margin, 88);

  const diagramX = margin;
  const notesX = diagramX + diagramWidth + gap;
  const inner = 28;
  context.fillStyle = '#fff';
  context.fillRect(diagramX, contentTop, diagramWidth, contentHeight);
  context.save();
  context.beginPath();
  context.rect(diagramX, contentTop, diagramWidth, contentHeight);
  context.clip();
  context.strokeStyle = '#dbe7f4';
  context.lineWidth = 1;
  for (let x = diagramX; x <= diagramX + diagramWidth; x += 32) {
    context.beginPath();
    context.moveTo(x, contentTop);
    context.lineTo(x, contentTop + contentHeight);
    context.stroke();
  }
  for (let y = contentTop; y <= contentTop + contentHeight; y += 32) {
    context.beginPath();
    context.moveTo(diagramX, y);
    context.lineTo(diagramX + diagramWidth, y);
    context.stroke();
  }

  const drawingAspect = drawing.aspect || 4 / 3;
  const availableWidth = diagramWidth - inner * 2;
  const availableHeight = contentHeight - inner * 2;
  const drawWidth = Math.min(availableWidth, availableHeight * drawingAspect);
  const drawHeight = drawWidth / drawingAspect;
  const drawX = diagramX + (diagramWidth - drawWidth) / 2;
  const drawY = contentTop + (contentHeight - drawHeight) / 2;
  context.lineCap = 'round';
  context.lineJoin = 'round';
  (drawing.strokes || []).forEach(stroke => {
    context.beginPath();
    context.strokeStyle = stroke.color;
    context.lineWidth = 4;
    stroke.points.forEach((point, index) => {
      const x = drawX + point.x * drawWidth;
      const y = drawY + point.y * drawHeight;
      if (index === 0) context.moveTo(x, y);
      else context.lineTo(x, y);
    });
    if (stroke.points.length === 1) {
      const point = stroke.points[0];
      context.lineTo(drawX + point.x * drawWidth + 0.1, drawY + point.y * drawHeight + 0.1);
    }
    context.stroke();
  });

  const markerFontSize = Math.max(26, Math.min(42, drawWidth * 0.05));
  context.fillStyle = '#102b4e';
  context.font = `700 ${markerFontSize}px Arial, sans-serif`;
  context.textAlign = 'center';
  context.textBaseline = 'middle';
  (drawing.markers || []).forEach(marker => {
    context.fillText(String(marker.number), drawX + marker.x * drawWidth, drawY + marker.y * drawHeight);
  });
  context.restore();

  context.strokeStyle = '#172554';
  context.lineWidth = 3;
  drawRoundedRect(context, notesX, contentTop, notesWidth, contentHeight, 18);
  context.stroke();
  context.fillStyle = '#172554';
  context.textAlign = 'left';
  context.textBaseline = 'top';
  if (noteLines.length) {
    context.font = '28px Arial, sans-serif';
    noteLines.forEach((line, index) => {
      context.fillText(line, notesX + notePadding, contentTop + notePadding + index * 44);
    });
  } else {
    context.font = '28px Arial, sans-serif';
    context.fillStyle = '#748198';
    context.fillText('Chưa có ghi chú', notesX + notePadding, contentTop + notePadding);
  }

  const totalTop = contentTop + contentHeight - notePadding - totalBlockHeight;
  context.beginPath();
  context.moveTo(notesX + notePadding, totalTop - 12);
  context.lineTo(notesX + notesWidth - notePadding, totalTop - 12);
  context.strokeStyle = '#e7edf5';
  context.lineWidth = 2;
  context.stroke();
  context.fillStyle = '#102b4e';
  context.font = '700 28px Arial, sans-serif';
  totalLines.forEach((line, index) => {
    context.fillText(line, notesX + notePadding, totalTop + index * 36);
  });
  if (noteTotal.unpricedCount) {
    context.fillStyle = '#748198';
    context.font = '20px Arial, sans-serif';
    context.fillText(
      `Chưa tính ${noteTotal.unpricedCount} mục chưa có giá.`,
      notesX + notePadding,
      totalTop + totalLines.length * 36 + 6
    );
  }
  return image;
}

export function createGiftDrawing(canvas, {
  colorInput,
  undoButton,
  redoButton,
  clearButton,
  penButton,
  numberButton,
  status
}) {
  const context = canvas.getContext('2d');
  if (!context) throw new Error('Không thể khởi tạo vùng vẽ sơ đồ Quà Tết.');

  let strokes = [];
  let markers = [];
  let activePointerId = null;
  let mode = 'draw';
  const undoStack = [];
  const redoStack = [];

  function updateTools() {
    const empty = strokes.length === 0 && markers.length === 0;
    undoButton.disabled = activePointerId !== null || undoStack.length === 0;
    redoButton.disabled = activePointerId !== null || redoStack.length === 0;
    clearButton.disabled = activePointerId !== null || empty;
    penButton.setAttribute('aria-pressed', String(mode === 'draw'));
    numberButton.setAttribute('aria-pressed', String(mode === 'number'));
    canvas.classList.toggle('number-mode', mode === 'number');
  }

  function render() {
    const { width, height } = canvas.getBoundingClientRect();
    if (!width || !height) return;

    const pixelRatio = Math.min(window.devicePixelRatio || 1, 3);
    const canvasWidth = Math.round(width * pixelRatio);
    const canvasHeight = Math.round(height * pixelRatio);
    if (canvas.width !== canvasWidth || canvas.height !== canvasHeight) {
      canvas.width = canvasWidth;
      canvas.height = canvasHeight;
    }
    context.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
    context.clearRect(0, 0, width, height);
    context.lineCap = 'round';
    context.lineJoin = 'round';

    strokes.forEach(stroke => {
      context.beginPath();
      context.strokeStyle = stroke.color;
      context.lineWidth = stroke.width;
      stroke.points.forEach((point, index) => {
        const x = point.x * width;
        const y = point.y * height;
        if (index === 0) context.moveTo(x, y);
        else context.lineTo(x, y);
      });
      if (stroke.points.length === 1) {
        const point = stroke.points[0];
        context.lineTo(point.x * width + 0.1, point.y * height + 0.1);
      }
      context.stroke();
    });

    context.fillStyle = '#102b4e';
    context.font = `700 ${Math.max(20, Math.min(32, width * 0.07))}px Arial, sans-serif`;
    context.textAlign = 'center';
    context.textBaseline = 'middle';
    markers.forEach(marker => {
      context.fillText(String(marker.number), marker.x * width, marker.y * height);
    });
  }

  function drawSegment(stroke, start, end) {
    const bounds = canvas.getBoundingClientRect();
    context.beginPath();
    context.strokeStyle = stroke.color;
    context.lineWidth = stroke.width;
    context.lineCap = 'round';
    context.lineJoin = 'round';
    context.moveTo(start.x * bounds.width, start.y * bounds.height);
    context.lineTo(end.x * bounds.width, end.y * bounds.height);
    context.stroke();
  }

  function pointFromEvent(event) {
    const bounds = canvas.getBoundingClientRect();
    return {
      x: Math.max(0, Math.min(1, (event.clientX - bounds.left) / bounds.width)),
      y: Math.max(0, Math.min(1, (event.clientY - bounds.top) / bounds.height))
    };
  }

  function recordAction(action) {
    undoStack.push(action);
    if (undoStack.length > MAX_HISTORY) undoStack.shift();
    redoStack.length = 0;
    updateTools();
  }

  function removeByReference(items, item) {
    const index = items.lastIndexOf(item);
    if (index !== -1) items.splice(index, 1);
  }

  function undo() {
    if (activePointerId !== null) return;
    const action = undoStack.pop();
    if (!action) return;
    if (action.type === 'stroke') removeByReference(strokes, action.stroke);
    else if (action.type === 'marker') removeByReference(markers, action.marker);
    else {
      strokes = action.strokes.map(cloneStroke);
      markers = cloneMarkers(action.markers);
    }
    redoStack.push(action);
    updateTools();
    render();
  }

  function redo() {
    if (activePointerId !== null) return;
    const action = redoStack.pop();
    if (!action) return;
    if (action.type === 'stroke') strokes.push(action.stroke);
    else if (action.type === 'marker') markers.push(action.marker);
    else {
      strokes = [];
      markers = [];
    }
    undoStack.push(action);
    updateTools();
    render();
  }

  function finishStroke(event) {
    if (event.pointerId !== activePointerId) return;
    const stroke = strokes[strokes.length - 1];
    const bounds = canvas.getBoundingClientRect();
    stroke.points = straightenPoints(stroke.points, bounds.width, bounds.height);
    activePointerId = null;
    recordAction({ type: 'stroke', stroke });
    render();
  }

  function setMode(nextMode) {
    mode = nextMode;
    status.textContent = mode === 'number'
      ? 'Chạm vào sơ đồ để đặt số tiếp theo.'
      : 'Vẽ các nét; sau khi nhấc bút, nét sẽ được làm thẳng.';
    updateTools();
  }

  canvas.addEventListener('pointerdown', event => {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    event.preventDefault();
    const point = pointFromEvent(event);
    if (mode === 'number') {
      if (markers.length >= MAX_MARKERS) {
        status.textContent = `Đã đạt giới hạn ${MAX_MARKERS} số trên sơ đồ.`;
        return;
      }
      const marker = { number: markers.length + 1, ...point };
      markers.push(marker);
      recordAction({ type: 'marker', marker });
      render();
      status.textContent = `Đã đặt số ${marker.number}. Nhập ghi chú cùng số ở bên cạnh.`;
      return;
    }

    const stroke = {
      color: colorInput.value,
      width: 3,
      points: [point]
    };
    strokes.push(stroke);
    activePointerId = event.pointerId;
    redoStack.length = 0;
    canvas.setPointerCapture(event.pointerId);
    updateTools();
    render();
  });

  canvas.addEventListener('pointermove', event => {
    if (event.pointerId !== activePointerId) return;
    const nextPoint = pointFromEvent(event);
    const stroke = strokes[strokes.length - 1];
    const previousPoint = stroke.points[stroke.points.length - 1];
    const bounds = canvas.getBoundingClientRect();
    const distance = Math.hypot(
      (nextPoint.x - previousPoint.x) * bounds.width,
      (nextPoint.y - previousPoint.y) * bounds.height
    );
    if (distance < 1.5) return;
    stroke.points.push(nextPoint);
    drawSegment(stroke, previousPoint, nextPoint);
  });

  canvas.addEventListener('pointerup', finishStroke);
  canvas.addEventListener('pointercancel', finishStroke);
  undoButton.addEventListener('click', undo);
  redoButton.addEventListener('click', redo);
  clearButton.addEventListener('click', () => {
    if (!strokes.length && !markers.length) return;
    recordAction({
      type: 'clear',
      strokes: strokes.map(cloneStroke),
      markers: cloneMarkers(markers)
    });
    strokes = [];
    markers = [];
    render();
  });
  penButton.addEventListener('click', () => setMode('draw'));
  numberButton.addEventListener('click', () => setMode(mode === 'number' ? 'draw' : 'number'));
  window.addEventListener('resize', render);
  updateTools();

  return {
    load(drawing) {
      strokes = drawing?.strokes?.map(cloneStroke) || [];
      markers = cloneMarkers(drawing?.markers || []);
      undoStack.length = 0;
      strokes.slice(-MAX_HISTORY).forEach(stroke => undoStack.push({ type: 'stroke', stroke }));
      const markerHistoryCount = Math.max(0, MAX_HISTORY - undoStack.length);
      if (markerHistoryCount) {
        markers.slice(-markerHistoryCount).forEach(marker => undoStack.push({ type: 'marker', marker }));
      }
      redoStack.length = 0;
      setMode('draw');
      render();
    },
    getDrawing() {
      const bounds = canvas.getBoundingClientRect();
      return {
        version: DRAWING_VERSION,
        aspect: bounds.height ? bounds.width / bounds.height : 4 / 3,
        strokes: strokes.map(cloneStroke),
        markers: cloneMarkers(markers)
      };
    }
  };
}
