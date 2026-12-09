import { initializeApp } from 'https://www.gstatic.com/firebasejs/11.10.0/firebase-app.js';
import { getAuth, getRedirectResult, GoogleAuthProvider, onAuthStateChanged, sendPasswordResetEmail, signInWithEmailAndPassword, signInWithPopup, signInWithRedirect, signOut } from 'https://www.gstatic.com/firebasejs/11.10.0/firebase-auth.js';
import { getDatabase, child, onDisconnect, onValue, push, ref, remove, runTransaction, serverTimestamp, set, update } from 'https://www.gstatic.com/firebasejs/11.10.0/firebase-database.js';
import { mergeGiftDrawingData } from './gift-drawing.js';

const firebaseConfig = {
  apiKey: 'AIzaSyAI-RIffDR2eBT3ZTV9DLDE38_Oz7_PTTI',
  authDomain: 'quanlygiadinh-94ced.firebaseapp.com',
  databaseURL: 'https://quanlygiadinh-94ced-default-rtdb.firebaseio.com',
  projectId: 'quanlygiadinh-94ced',
  storageBucket: 'quanlygiadinh-94ced.firebasestorage.app',
  messagingSenderId: '786194232346',
  appId: '1:786194232346:web:dfca018b4fbc406d130da3',
  measurementId: 'G-ZF345MDWZ4'
};

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const database = getDatabase(app);
const transactionsRef = ref(database, 'households/quanlygiadinh-94ced/transactions');
const goldPurchasesRef = ref(database, 'households/quanlygiadinh-94ced/goldFund/purchases');
const goldContributionsRef = ref(database, 'households/quanlygiadinh-94ced/goldFund/contributions');
const giftBasketsRef = ref(database, 'households/quanlygiadinh-94ced/giftBaskets');
const mergedContributionMonthGroupsRef = ref(database, 'households/quanlygiadinh-94ced/goldFund/mergedContributionMonthGroups');
const householdSettingsRef = ref(database, 'households/quanlygiadinh-94ced/settings');
const giftDrawingPresenceRef = ref(database, 'households/quanlygiadinh-94ced/giftDrawingPresence');

function encodeMergedContributionMonthGroups(groups) {
  return {
    initialized: true,
    version: 2,
    groups: groups.length ? groups : null
  };
}

function decodeMergedContributionMonthGroups(value) {
  if (value === null) return null;
  if (value?.initialized === true && [1, 2].includes(value.version)) {
    return value.groups === null ? [] : value.groups;
  }
  return value;
}

function createRecordCollection(collectionRef) {
  let records = Object.create(null);
  let writeQueue = Promise.resolve();

  function enqueueUpdate(createUpdates) {
    const operation = writeQueue.then(async () => {
      const updates = createUpdates();
      const entries = Object.entries(updates);
      if (!entries.length) return;

      await update(collectionRef, updates);
      for (const [id, value] of entries) {
        if (value === null) delete records[id];
        else records[id] = value;
      }
    });
    writeQueue = operation.catch(() => {});
    return operation;
  }

  function replace(items) {
    const next = Object.fromEntries(items.map(item => [item.id, item]));
    return enqueueUpdate(() => {
      const updates = [];
      for (const id of Object.keys(records)) {
        if (!Object.prototype.hasOwnProperty.call(next, id)) updates.push([id, null]);
      }
      for (const [id, item] of Object.entries(next)) {
        if (!Object.prototype.hasOwnProperty.call(records, id) || JSON.stringify(records[id]) !== JSON.stringify(item)) {
          updates.push([id, item]);
        }
      }
      return Object.fromEntries(updates);
    });
  }

  function writeChanges(items) {
    const changes = Object.fromEntries(items.map(item => [item.id, item]));
    return enqueueUpdate(() => {
      const updates = [];
      for (const [id, item] of Object.entries(changes)) {
        if (!Object.prototype.hasOwnProperty.call(records, id) || JSON.stringify(records[id]) !== JSON.stringify(item)) {
          updates.push([id, item]);
        }
      }
      return Object.fromEntries(updates);
    });
  }

  function removeRecords(ids) {
    return enqueueUpdate(() => Object.fromEntries(
      ids.filter(id => Object.prototype.hasOwnProperty.call(records, id)).map(id => [id, null])
    ));
  }

  function observe(callback, onError) {
    return onValue(collectionRef, snapshot => {
      const data = snapshot.val();
      records = Object.assign(Object.create(null), data && typeof data === 'object' ? data : {});
      callback(data && typeof data === 'object' ? Object.values(data) : null);
    }, onError);
  }

  return { observe, replace, writeChanges, removeRecords };
}

const transactionRecords = createRecordCollection(transactionsRef);
const goldPurchaseRecords = createRecordCollection(goldPurchasesRef);
const goldContributionRecords = createRecordCollection(goldContributionsRef);
const giftBasketRecords = createRecordCollection(giftBasketsRef);

export function observeAuth(callback, onError) {
  return onAuthStateChanged(auth, callback, onError);
}

export function login(email, password) {
  return signInWithEmailAndPassword(auth, email, password);
}

export function loginWithGoogle() {
  return signInWithPopup(auth, new GoogleAuthProvider());
}

export function loginWithGoogleRedirect() {
  return signInWithRedirect(auth, new GoogleAuthProvider());
}

export function completeGoogleRedirect() {
  return getRedirectResult(auth);
}

export function sendPasswordReset(email) {
  return sendPasswordResetEmail(auth, email);
}

export function logout() {
  return signOut(auth);
}

export function observeTransactions(callback, onError) {
  return transactionRecords.observe(callback, onError);
}

export function writeTransactions(transactions) {
  return transactionRecords.replace(transactions);
}

export function observeGoldPurchases(callback, onError) {
  return goldPurchaseRecords.observe(callback, onError);
}

export function writeGoldPurchases(purchases) {
  return goldPurchaseRecords.replace(purchases);
}

export function observeGoldContributions(callback, onError) {
  return goldContributionRecords.observe(callback, onError);
}

export function writeGoldContributions(contributions) {
  return goldContributionRecords.replace(contributions);
}

export function writeGoldContributionChanges(contributions) {
  return goldContributionRecords.writeChanges(contributions);
}

export function writeGoldContribution(contribution) {
  return writeGoldContributionChanges([contribution]);
}

export function removeGoldContribution(id) {
  return goldContributionRecords.removeRecords([id]);
}

export function observeGiftBaskets(callback, onError) {
  return giftBasketRecords.observe(callback, onError);
}

export function writeGiftBasketChanges(baskets) {
  return Promise.all(baskets.map(async basket => {
    const basketRef = child(giftBasketsRef, basket.id);
    const result = await runTransaction(basketRef, currentBasket => {
      const nextBasket = { ...basket };
      if (currentBasket && typeof currentBasket === 'object'
        && Object.prototype.hasOwnProperty.call(currentBasket, 'drawing')) {
        nextBasket.drawing = currentBasket.drawing;
      } else {
        delete nextBasket.drawing;
      }
      return nextBasket;
    }, { applyLocally: false });
    if (!result.committed) throw new Error(`Không thể cập nhật danh sách Quà Tết ${basket.id}.`);
  }));
}

export function replaceGiftBaskets(baskets) {
  return giftBasketRecords.replace(baskets);
}

export async function saveCollaborativeGiftDrawing(basketId, drawing, options = {}) {
  const basketRef = child(giftBasketsRef, basketId);
  const result = await runTransaction(basketRef, currentBasket => {
    if (!currentBasket || typeof currentBasket !== 'object') return;
    const mergedDrawing = mergeGiftDrawingData(currentBasket.drawing, drawing, options);
    return { ...currentBasket, drawing: mergedDrawing };
  }, { applyLocally: false });
  if (!result.committed) throw new Error('Không tìm thấy danh sách Quà Tết để lưu sơ đồ.');
  return result.snapshot.val();
}

export function observeGiftDrawingPresence(basketId, identity, onChange, onError) {
  const presenceRef = child(giftDrawingPresenceRef, basketId);
  const uidRef = child(presenceRef, identity.uid);
  const sessionRef = push(uidRef);
  const connectedRef = ref(database, '.info/connected');
  const removeOnDisconnect = onDisconnect(sessionRef);
  let latestPresence = {};
  let connected = false;
  let ready = false;
  let stopped = false;

  function publish() {
    if (!connected || !ready || stopped) return Promise.resolve();
    return set(sessionRef, {
      uid: identity.uid,
      name: identity.name,
      updatedAt: serverTimestamp(),
      ...latestPresence
    }).catch(onError);
  }

  const stopPresence = onValue(presenceRef, snapshot => {
    const peers = [];
    const now = Date.now();
    snapshot.forEach(userSnapshot => {
      if (userSnapshot.key === identity.uid) return;
      let newestSession = null;
      userSnapshot.forEach(sessionSnapshot => {
        const session = sessionSnapshot.val();
        if (!session || typeof session !== 'object'
          || !Number.isFinite(session.updatedAt)
          || now - session.updatedAt > 30000) return;
        if (!newestSession || session.updatedAt > newestSession.updatedAt) newestSession = session;
      });
      if (newestSession) peers.push(newestSession);
    });
    onChange(peers);
  }, onError);

  const stopConnection = onValue(connectedRef, snapshot => {
    const wasConnected = connected;
    connected = snapshot.val() === true;
    if (!connected) {
      ready = false;
      return;
    }
    if (wasConnected && ready) return;
    removeOnDisconnect.remove()
      .then(() => {
        if (stopped) return;
        ready = true;
        return publish();
      })
      .catch(onError);
  }, onError);

  return {
    publish(presence) {
      latestPresence = presence;
      return publish();
    },
    stop() {
      stopped = true;
      stopPresence();
      stopConnection();
      ready = false;
      removeOnDisconnect.cancel().catch(onError);
      remove(sessionRef).catch(onError);
    }
  };
}

export function observeMergedContributionMonthGroups(callback, onError) {
  return onValue(mergedContributionMonthGroupsRef, snapshot => {
    callback(decodeMergedContributionMonthGroups(snapshot.val()));
  }, onError);
}

export function writeMergedContributionMonthGroups(groups) {
  return set(mergedContributionMonthGroupsRef, encodeMergedContributionMonthGroups(groups));
}

export function observeHouseholdSettings(callback, onError) {
  return onValue(householdSettingsRef, snapshot => callback(snapshot.val()), onError);
}

export function writeHouseholdSettings(settings) {
  return update(householdSettingsRef, settings);
}
