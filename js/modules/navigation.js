import { $ } from './data.js';
export function initNavigation(){
 const titles={reports:'Báo cáo tháng',gold:'Quỹ vàng',gifts:'Quà Tết',funds:'Nguồn tiền'};
 function go(page){document.querySelectorAll('.page').forEach(x=>x.classList.remove('active'));$('page-'+page).classList.add('active');document.querySelectorAll('[data-page]').forEach(x=>x.classList.toggle('active',x.dataset.page===page));$('pageTitle').textContent=titles[page]||'Gia Đình';$('reportCurrentBalanceCard').hidden=page!=='reports';$('appTopbar').classList.toggle('report-mode',page==='reports');$('addBtn').hidden=page==='gold'||page==='gifts';$('goldPurchaseToggle').hidden=page!=='gold';$('giftDrawPlan').hidden=page!=='gifts';}
 $('appShell').addEventListener('click',e=>{
  const b=e.target.closest('button[data-page]');
  if(!b)return;
  if(b.dataset.page==='settings'){
   $('settingsBackdrop').classList.add('show');
   b.setAttribute('aria-expanded','true');
   $('familyName').focus();
   return;
  }
  go(b.dataset.page);
 });document.querySelectorAll('[data-goto]').forEach(b=>b.addEventListener('click',()=>go(b.dataset.goto)));
 $('page-gold').addEventListener('click',e=>{
  const button=e.target.closest('button[data-gold-section-toggle]');
  if(!button)return;
  const expanded=button.getAttribute('aria-expanded')==='true';
  button.setAttribute('aria-expanded',String(!expanded));
  button.closest('.gold-fund-section').classList.toggle('is-open',!expanded);
 });
}
