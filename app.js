/* Leads da Recepção — app ligado ao Supabase (projeto FATURAMENTO CONVENIOS, tabelas leads_*)
 * Sem login: a recepção escolhe a unidade e preenche os pacientes de HOJE (o banco só deixa ver e alterar hoje).
 * Admin (mesmo login do Faturamento, e-mail em leads_usuarios): sobe a listagem, escolhe os parâmetros,
 * vê qualquer dia, o painel e as estatísticas. */
const SUPABASE_URL = 'https://nlsydbsqkztljvmpwyqv.supabase.co';
const SUPABASE_KEY = 'sb_publishable_PW1vTC2ChFiKQBWswBnIag_Rxqk5N77'; // chave pública (publishable); o acesso é controlado pelas regras do banco
const sb = window.supabase.createClient(SUPABASE_URL, SUPABASE_KEY);
const $ = id => document.getElementById(id);

/* ---------- utilidades ---------- */
const pad2 = n => String(n).padStart(2, '0');
const esc = v => String(v ?? '').replace(/[&<>"]/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;'}[c]));
const N = v => String(v ?? '').trim().replace(/\s+/g, ' ').toUpperCase();          // como os valores ficam no banco
const fold = v => String(v ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
const nf = n => Number(n || 0).toLocaleString('pt-BR');
const pct = x => x === '' || x == null ? '—' : (x * 100).toFixed(1).replace('.', ',') + '%';
const toISO = d => d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
const fromISO = x => { const [y, m, d] = x.split('-').map(Number); return new Date(y, m - 1, d); };
const br = x => x ? x.split('-').reverse().join('/') : '';
const hojeSP = () => new Date().toLocaleDateString('sv-SE', {timeZone: 'America/Sao_Paulo'});
function toast(m) { const t = document.createElement('div'); t.className = 'toast'; t.setAttribute('role', 'status'); t.textContent = m; document.body.append(t); setTimeout(() => t.remove(), 3200); }
const erro = (e, quando) => { console.error(e); toast('Erro ao ' + quando + ': ' + (e && e.message || e)); };
const aguarde = '<p class="carregando">Carregando…</p>';
const table = (cab, linhas, opts = {}) => `<div class="scroll${opts.tall ? ' tall' : ''}"><table><thead><tr>${cab.map((c, i) => `<th class="${i ? 'n' : ''}">${esc(c)}</th>`).join('')}</tr></thead><tbody>${linhas.map(l => `<tr class="${l.cls || ''}">${l.v.map((x, i) => `<td class="${i ? 'n' : ''}">${x}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
async function todas(q, passo = 1000) {   // busca paginada (o Supabase devolve no máximo 1000 por vez)
  const out = [];
  for (let i = 0; ; i += passo) {
    const {data, error} = await q().range(i, i + passo - 1);
    if (error) throw error;
    out.push(...data); if (data.length < passo) return out;
  }
}

/* ---------- blocos e status de venda ---------- */
const BLOCOS = ['CONVERSÃO', 'EM ABERTO', 'PERDA REAL', 'FALHA INTERNA', 'SEM CRITÉRIO'];
const CLS = {'CONVERSÃO': 'bk-conv', 'EM ABERTO': 'bk-aberto', 'PERDA REAL': 'bk-perda', 'FALHA INTERNA': 'bk-falha', 'SEM CRITÉRIO': 'bk-sem'};
const COR = {'CONVERSÃO': '#14663f', 'EM ABERTO': '#c99a00', 'PERDA REAL': '#8f1f33', 'FALHA INTERNA': '#c46a12', 'SEM CRITÉRIO': '#8a96a8'};
let STATUS = [], blocoDe = {};          // [[nome, bloco]]
const novo = () => ({total: 0, sem: 0, bloco: {}, status: {}});
const soma = (c, l) => { c.total++; if (!l.status) { c.sem++; return; } c.status[l.status] = (c.status[l.status] || 0) + 1; const b = blocoDe[l.status] || 'SEM BLOCO'; c.bloco[b] = (c.bloco[b] || 0) + 1; };
const conv = c => { const d = ['CONVERSÃO', 'EM ABERTO', 'PERDA REAL', 'FALHA INTERNA'].reduce((a, b) => a + (c.bloco[b] || 0), 0); return d ? (c.bloco['CONVERSÃO'] || 0) / d : ''; };
const pree = c => c.total ? (c.total - c.sem) / c.total : '';
const mesesFuturos = () => { const h = new Date(), L = []; for (let i = 0; i < 25; i++) { const d = new Date(h.getFullYear(), h.getMonth() + i, 1); L.push(pad2(d.getMonth() + 1) + '/' + d.getFullYear()); } return L; };

/* ---------- unidades ---------- */
let UNIDS = [];                                  // [{cod, nome}] ativas
const nomeU = cod => (UNIDS.find(u => u.cod === cod) || {}).nome || cod;
async function carregarBasicos() {
  const [u, s] = await Promise.all([
    sb.from('leads_parametro').select('valor,detalhe,incluir').eq('categoria', 'UNIDADE').eq('incluir', true),
    sb.from('leads_status_venda').select('nome,bloco').order('ordem')]);
  if (u.error) throw u.error; if (s.error) throw s.error;
  const ordem = ['AB', 'ALVO', 'CACH', 'CNAS', 'CAVA', 'CENT', 'GRAV', 'REST', 'VIAM'];
  UNIDS = u.data.map(x => ({cod: x.valor, nome: x.detalhe || x.valor}))
    .sort((a, b) => ((ordem.indexOf(a.cod) + 1) || 99) - ((ordem.indexOf(b.cod) + 1) || 99) || a.nome.localeCompare(b.nome, 'pt-BR'));
  STATUS = s.data.map(x => [x.nome, x.bloco]); blocoDe = Object.fromEntries(STATUS);
}

/* ---------- estado ---------- */
const ST = {unidade: null, dataDia: hojeSP(), painelIni: null, painelFim: null, ini: null, fim: null, unid: 'TODAS', esp: 'TODAS', evol: 'MÊS', busca: '', pk: null, pkMes: null, pkSel: null};
{ const h = fromISO(hojeSP()); ST.ini = ST.painelIni = toISO(new Date(h.getFullYear(), h.getMonth(), 1)); ST.fim = ST.painelFim = toISO(new Date(h.getFullYear(), h.getMonth() + 1, 0)); }
try { ST.unidade = localStorage.getItem('leads-unidade'); } catch (e) {}
{ const u = new URLSearchParams(location.search).get('u'); if (u) ST.unidade = N(u); }

/* ---------- sessão / admin (igual ao Faturamento) ---------- */
let SESSAO = null, ADMIN = false, DEPOIS = '#dia', RECUPERANDO = false;
async function atualizarSessao(session) {
  SESSAO = session ? {email: session.user.email} : null;
  ADMIN = false;
  if (session) {
    const {data, error} = await sb.rpc('leads_eh_admin');
    if (error) erro(error, 'verificar o acesso');
    ADMIN = data === true;
    if (!ADMIN && !RECUPERANDO) {
      await sb.auth.signOut(); SESSAO = null;
      lgMsg('Este e-mail não está cadastrado como administrador do painel de leads.', 'err');
    }
  }
  renderWho();
}
function renderWho() {
  const w = $('who');
  document.querySelectorAll('.lk').forEach(e => e.hidden = ADMIN);
  $('tab-estat').hidden = !ADMIN; $('tab-param').hidden = !ADMIN;
  if (SESSAO && ADMIN) {
    const nome = SESSAO.email.split('@')[0];
    w.innerHTML = `<span class="avatar">${esc(nome.slice(0, 2).toUpperCase())}</span><span><b>${esc(nome)}</b><br>Administrador</span><button type="button" class="btn out" id="btn-sair">Sair</button>`;
    $('btn-sair').onclick = async () => { await sb.auth.signOut(); toast('Você saiu'); location.hash = '#dia'; };
  } else w.innerHTML = '<a class="btn out" href="#login" style="text-decoration:none">Entrar</a>';
}
const lgMsg = (t, c) => { const m = $('lg-msg'); m.textContent = t; m.className = 'lg-msg' + (c ? ' ' + c : ''); };
$('lg-form').addEventListener('submit', async e => {
  e.preventDefault();
  const em = $('lg-email'), pw = $('lg-pass'), bt = e.submitter || document.querySelector('.lg-go');
  if (RECUPERANDO) {
    if (pw.value.length < 8) { lgMsg('A nova senha precisa ter pelo menos 8 caracteres.', 'err'); return; }
    bt.disabled = true;
    const {error} = await sb.auth.updateUser({password: pw.value}); bt.disabled = false;
    if (error) { lgMsg(error.message, 'err'); return; }
    RECUPERANDO = false; pw.value = ''; modoLogin();
    await atualizarSessao((await sb.auth.getSession()).data.session);
    toast('Senha atualizada'); location.hash = '#dia'; return;
  }
  const okE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(em.value.trim());
  if (!okE || !pw.value) { lgMsg(!okE ? 'Digite um e-mail válido.' : 'Digite sua senha.', 'err'); return; }
  bt.disabled = true; lgMsg('Entrando…');
  const {data, error} = await sb.auth.signInWithPassword({email: em.value.trim().toLowerCase(), password: pw.value});
  bt.disabled = false;
  if (error) { lgMsg(error.message === 'Invalid login credentials' ? 'E-mail ou senha incorretos.' : error.message, 'err'); return; }
  pw.value = '';
  await atualizarSessao(data.session);
  if (!ADMIN) return;
  lgMsg(''); toast('Bem-vindo, ' + SESSAO.email.split('@')[0]);
  const alvo = DEPOIS === '#login' ? '#dia' : DEPOIS;
  if (location.hash === alvo) route(); else location.hash = alvo;
});
$('lg-forgot').onclick = async () => {
  const em = $('lg-email').value.trim();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(em)) { lgMsg('Digite seu e-mail acima para receber o link de redefinição.', 'err'); return; }
  const {error} = await sb.auth.resetPasswordForEmail(em, {redirectTo: location.origin + location.pathname});
  lgMsg(error ? error.message : 'Se o e-mail estiver cadastrado, um link para criar nova senha foi enviado para ' + em + '.', error ? 'err' : 'ok');
};
function modoRecuperar() {
  RECUPERANDO = true; location.hash = '#login';
  $('lg-t').textContent = 'Criar nova senha'; $('lg-why').textContent = 'Digite a nova senha (mínimo 8 caracteres).';
  $('lg-email').closest('label').hidden = true; $('lg-forgot').hidden = true; document.querySelector('.lg-go').textContent = 'Salvar senha';
  $('lg-pass').autocomplete = 'new-password';
}
function modoLogin() {
  $('lg-t').textContent = 'Acesso de administrador';
  $('lg-email').closest('label').hidden = false; $('lg-forgot').hidden = false; document.querySelector('.lg-go').textContent = 'Entrar';
  $('lg-pass').autocomplete = 'current-password';
}

/* =====================================================================
   1 · PACIENTES DO DIA
   ===================================================================== */
const ESPERA = 60000;          // 1 minuto depois de completo, o paciente desce para "Já abordados"
let DIA = {chave: null, linhas: [], carregado: false};
const salvando = {};
const completo = l => !!(String(l.quem || '').trim() && l.status);
const desceu = l => completo(l) && l.concl != null && (Date.now() - l.concl >= ESPERA);
const diaAtual = () => ST.dataDia;                     // abre sempre em hoje; dá para navegar pelos dias
const podeEditar = () => ADMIN || diaAtual() === hojeSP();   // recepção só classifica o dia de hoje
const somaDias = (iso, n) => { const d = fromISO(iso); d.setDate(d.getDate() + n); return toISO(d); };
const SEMANA = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb'];
async function carregarDia(silencioso) {
  const u = ST.unidade, d = diaAtual(); if (!u) return;
  const chave = u + '|' + d + '|' + ADMIN;
  if (!silencioso || DIA.chave !== chave) { if (DIA.chave !== chave) { ST.fMed = ''; ST.fEsp = ''; } DIA = {chave, linhas: [], carregado: false}; }
  const cols = 'id,cod_age,hora,paciente,grupo,convenio,medico,especialidade,quem_abordou,status_venda,realizacao_futura,observacao,concluido_em';
  const q = ADMIN ? sb.from('leads_vw').select(cols).eq('conta', true) : sb.from('leads_paciente').select(cols);
  const {data, error} = await q.eq('unidade_cod', u).eq('data', d).order('hora');
  if (error) { if (!silencioso) erro(error, 'carregar os pacientes'); return; }
  if (DIA.chave !== chave) return;
  if (silencioso && (Object.keys(salvando).length || ocupado())) return;
  const antes = Object.fromEntries(DIA.linhas.map(l => [l.id, l]));
  DIA = {chave, carregado: true, linhas: data.map(r => ({
    id: r.id, cod: r.cod_age, hora: r.hora || '', pac: r.paciente || '', grupo: r.grupo || '', conv: r.convenio || '', med: r.medico || '', esp: r.especialidade || '',
    quem: r.quem_abordou || '', status: r.status_venda || '', futura: r.realizacao_futura || '', obs: r.observacao || '',
    concl: r.concluido_em ? (antes[r.id] && antes[r.id].concl) || Date.parse(r.concluido_em) : null}))};
  if (vista() === 'dia') render();
}
const ocupado = () => { const a = document.activeElement; return !!(a && a.tagName === 'INPUT' && a.closest && a.closest('#tabela-dia')); };

function escolhaUnidade() {
  return `<div class="escolha"><h2>Qual é a sua unidade?</h2>
  <div class="ugrid">${UNIDS.map(u => `<button type="button" data-uni="${esc(u.cod)}">${esc(u.nome)}<small>${esc(u.cod)}</small></button>`).join('')}</div>
  <p class="note">O navegador lembra da escolha. Para trocar depois, use "Trocar unidade".</p></div>`;
}
function linhaDia(l) {
  const b = l.status ? blocoDe[l.status] : '';
  const falta = completo(l) && !desceu(l) && l.concl != null ? Math.max(0, Math.ceil((ESPERA - (Date.now() - l.concl)) / 1000)) : null;
  const opts = '<option value=""></option>' + STATUS.map(s => `<option${s[0] === l.status ? ' selected' : ''}>${esc(s[0])}</option>`).join('');
  const M = mesesFuturos(); if (l.futura && !M.includes(l.futura)) M.push(l.futura);
  const meses = '<option value=""></option>' + M.map(m => `<option${m === l.futura ? ' selected' : ''}>${m}</option>`).join('');
  const sv = salvando[l.id] ? ' saving' : '';
  if (!podeEditar()) return `<tr class="${CLS[b] || ''}"><td>${esc(l.hora)}</td><td class="pac">${esc(l.pac)}</td><td>${esc(l.med)}</td><td>${esc(l.esp)}</td><td>${esc(l.grupo)}</td>
  <td>${esc(l.quem)}</td><td style="white-space:normal">${esc(l.status)}</td><td>${esc(l.futura)}</td><td style="white-space:normal">${esc(l.obs)}</td>
  <td>${b ? `<span class="chip ${b === 'CONVERSÃO' ? 'c-ok' : b === 'PERDA REAL' ? 'c-bad' : b === 'EM ABERTO' ? 'c-warn' : 'c-gray'}">${esc(b)}</span>` : ''}</td></tr>`;
  return `<tr class="${CLS[b] || ''}"><td>${esc(l.hora)}</td><td class="pac">${esc(l.pac)}</td><td>${esc(l.med)}</td><td>${esc(l.esp)}</td><td>${esc(l.grupo)}</td>
  <td class="ctrl${sv}"><input class="r-in" data-id="${l.id}" data-f="quem" value="${esc(l.quem)}" aria-label="Quem abordou ${esc(l.pac)}"></td>
  <td class="ctrl${sv}"><select class="r-sel" data-id="${l.id}" data-f="status" aria-label="Status de venda de ${esc(l.pac)}">${opts}</select>${falta != null ? `<span class="move" data-move="${l.id}">desce em ${falta}s</span>` : ''}</td>
  <td class="ctrl${sv}"><select class="r-sel mes" data-id="${l.id}" data-f="futura" aria-label="Realização futura de ${esc(l.pac)}">${meses}</select></td>
  <td class="ctrl${sv}"><input class="r-in obs" data-id="${l.id}" data-f="obs" value="${esc(l.obs)}" aria-label="Observação de ${esc(l.pac)}"></td>
  <td>${b ? `<span class="chip ${b === 'CONVERSÃO' ? 'c-ok' : b === 'PERDA REAL' ? 'c-bad' : b === 'EM ABERTO' ? 'c-warn' : 'c-gray'}">${esc(b)}</span>` : ''}</td></tr>`;
}
function dia() {
  if (!ST.unidade || !UNIDS.some(u => u.cod === ST.unidade)) return escolhaUnidade();
  const u = ST.unidade, d = diaAtual();
  const seletor = `<label for="f-unid-dia" style="display:flex;gap:8px;align-items:center;font-size:11px;text-transform:uppercase;letter-spacing:.05em;color:var(--muted)">Unidade<select id="f-unid-dia">${UNIDS.map(x => `<option value="${esc(x.cod)}"${x.cod === u ? ' selected' : ''}>${esc(x.nome)}</option>`).join('')}</select></label>`;
  const hj = d === hojeSP(), ehHoje = hj ? 'hoje, ' : SEMANA[fromISO(d).getDay()] + ', ';
  const nav = `<div class="dnav" role="group" aria-label="Dia"><button type="button" class="btn" id="d-ant" aria-label="Dia anterior">‹</button><input type="date" id="f-data" value="${d}" aria-label="Escolher o dia"><button type="button" class="btn" id="d-prox" aria-label="Próximo dia">›</button>${hj ? '' : '<button type="button" class="btn yellow" id="d-hoje">Voltar para hoje</button>'}</div>`;
  const topo = `<div class="unid-bar"><h1>${esc(nomeU(u))}<span>${ehHoje + br(d)}</span></h1>
    ${ADMIN ? seletor : `<button type="button" class="btn" id="btn-trocar">Trocar unidade</button>`}${nav}
    <label for="f-busca" style="display:flex;gap:8px;align-items:center;font-size:11px;text-transform:uppercase;letter-spacing:.05em;color:var(--muted)">Buscar<input id="f-busca" type="search" placeholder="Paciente, médico, especialidade" value="${esc(ST.busca)}" style="width:16em"></label>
    <span class="note" id="estado" style="margin:0 0 0 auto"></span>
    ${ADMIN ? `<button type="button" class="btn yellow" id="btn-up">Subir listagem</button>` : ''}</div>
    ${ADMIN ? upload() : ''}${podeEditar() ? '' : `<p class="aviso-ro">Você está vendo <b>${ehHoje + br(d)}</b> só para consulta. O status de venda só pode ser preenchido no dia de hoje.</p>`}`;
  if (!DIA.carregado || DIA.chave !== u + '|' + d + '|' + ADMIN) { if (DIA.chave !== u + '|' + d + '|' + ADMIN) carregarDia(); return topo + aguarde; }
  const q = fold(ST.busca.trim());
  const fm = ST.fMed || '', fe = ST.fEsp || '';
  const L = DIA.linhas.filter(l => (!fm || l.med === fm) && (!fe || l.esp === fe) && (!q || q.split(/\s+/).every(t => fold([l.pac, l.med, l.esp, l.cod].join(' ')).includes(t))));
  const ord = (a, b) => a.hora.localeCompare(b.hora) || a.pac.localeCompare(b.pac, 'pt-BR');   // sempre por horário
  const opc = (campo, atual) => { const base = DIA.linhas.filter(l => campo === 'med' ? (!fe || l.esp === fe) : (!fm || l.med === fm));
    const vs = [...new Set(base.map(l => l[campo]).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'pt-BR')); if (atual && !vs.includes(atual)) vs.unshift(atual);
    return '<option value="">Todos</option>' + vs.map(v => `<option${v === atual ? ' selected' : ''}>${esc(v)}</option>`).join(''); };
  const thF = (rot, id, campo, atual) => `<th class="thf${atual ? ' on' : ''}"><label for="${id}">${rot}</label><select id="${id}" aria-label="Filtrar ${rot.toLowerCase()}">${opc(campo, atual)}</select></th>`;
  const pend = L.filter(l => !desceu(l)).sort(ord), feitos = L.filter(desceu).sort(ord);
  const c = novo(); DIA.linhas.forEach(l => soma(c, l));
  const tiles = [['Pacientes', nf(c.total), 'da listagem do dia', ''], ['Pendentes', nf(DIA.linhas.filter(l => !desceu(l)).length), 'faltam abordar ou classificar', 'pend'],
    ['Conversão', nf(c.bloco['CONVERSÃO'] || 0), 'venda total ou parcial', 'good'], ['Perda real', nf(c.bloco['PERDA REAL'] || 0), 'motivos 5, 6, 8, 11 e 13', 'loss'],
    ['% conversão', pct(conv(c)), 'sem contar Sem critério', '']]
    .map(([k, v, s, cl]) => `<div class="tile ${cl}"><span class="k">${k}</span><span class="v">${v}</span><span class="s">${s}</span></div>`).join('');
  const faixa = (t, n, cls) => `<tr class="faixa ${cls}"><td colspan="10">${t} <b>${n}</b></td></tr>`;
  return `${topo}<section class="tiles" aria-label="Resumo do dia">${tiles}</section>
  <section class="panel"><div class="scroll" id="tabela-dia"><table><thead><tr><th>Hora</th><th>Paciente</th>${thF('Médico', 'f-med', 'med', fm)}${thF('Especialidade', 'f-esp', 'esp', fe)}<th>Grupo conv.</th>
    <th class="ctrl">Quem abordou?</th><th class="ctrl">Status de venda</th><th class="ctrl">Realização futura</th><th class="ctrl">Observação</th><th>Bloco</th></tr></thead>
  <tbody>${faixa('Pendentes', pend.length, 'f-pend')}${pend.length ? pend.map(linhaDia).join('') : `<tr><td colspan="10" class="vazio">${DIA.linhas.length ? (q || fm || fe ? 'Nenhum pendente com esse filtro.' : 'Nenhum paciente pendente. Bom trabalho!') : 'Ainda não há pacientes deste dia para esta unidade.'}</td></tr>`}
  ${faixa('Já abordados', feitos.length, 'f-feito')}${feitos.map(linhaDia).join('')}</tbody></table></div>
  <p class="note">Tudo é salvo na hora. Preencha <b>Quem abordou?</b> e <b>Status de venda</b>: 1 minuto depois o paciente desce para Já abordados. Se apagar um dos dois, ele volta para Pendentes.${ADMIN ? '' : ' Use ‹ › para ver outros dias; só o dia de hoje pode ser preenchido.'}</p></section>`;
}
async function salvar(l) {
  if (completo(l)) { if (l.concl == null) l.concl = Date.now(); } else l.concl = null;
  salvando[l.id] = (salvando[l.id] || 0) + 1; estado();
  const {data, error} = await sb.from('leads_paciente').update({quem_abordou: l.quem || null, status_venda: l.status || null, realizacao_futura: l.futura || null, observacao: l.obs || null})
    .eq('id', l.id).select('id');
  if (--salvando[l.id] <= 0) delete salvando[l.id];
  if (error) erro(error, 'salvar');
  else if (!data || !data.length) toast('Não salvou: este paciente não é mais de hoje ou saiu dos parâmetros. Recarregue a página.');
  estado(); if (!ocupado()) render();
}
function estado() { const e = $('estado'); if (e) e.textContent = Object.keys(salvando).length ? 'Salvando…' : (DIA.carregado ? 'Tudo salvo' : ''); }

/* ---------- subir listagem (admin) ---------- */
let UP = {aberto: false, nome: '', file: null, dados: null, linhas: 0, novos: null, enviando: false, msg: '', res: null};
const ABERTO = {};
const CATS = ['UNIDADE', 'GRUPO', 'CONVENIO', 'ESPECIALIDADE', 'MEDICO', 'AGENDA'];
const CAT_NOME = {UNIDADE: 'Unidades', GRUPO: 'Grupos de convênio', CONVENIO: 'Convênios', ESPECIALIDADE: 'Especialidades', MEDICO: 'Médicos', AGENDA: 'Status da agenda'};
const CAT_UM = {UNIDADE: 'Unidade', GRUPO: 'Grupo de convênio', CONVENIO: 'Convênio', ESPECIALIDADE: 'Especialidade', MEDICO: 'Médico', AGENDA: 'Status da agenda'};
const PADRAO_NOVO = {UNIDADE: false, GRUPO: false, CONVENIO: true, ESPECIALIDADE: false, MEDICO: true, AGENDA: true};
const COLS = {UNIDADE: 'UNID', GRUPO: 'GRUPOCONV.', CONVENIO: 'CONVÊNIO', ESPECIALIDADE: 'ESPECIALIDADE', MEDICO: 'MÉDICO', AGENDA: 'STATUS'};
function upload() {
  if (!UP.aberto) return '';
  if (!CFG) pedirCfg();
  if (CFG && UP.dados && !UP.novos) analisar();
  let corpo = '';
  if (UP.res) corpo = `<p class="up-msg ok"><b>${nf(UP.res.novos)}</b> pacientes novos lançados. ${nf(UP.res.repetidos)} já estavam na base${UP.res.agenda ? ` (${nf(UP.res.agenda)} tiveram o status da agenda atualizado, ex.: cancelados)` : ''}.</p>`;
  else if (UP.dados && !CFG) corpo = aguarde;
  else if (UP.dados) corpo = previa();
  return `<div class="upbox"><div class="up-h">Subir listagem diária</div>
    <p class="up-msg${UP.msg && UP.msg.startsWith('!') ? ' err' : ''}" aria-live="polite">${esc((UP.msg || '').replace(/^!/, '') || (UP.nome ? UP.nome + ': ' + nf(UP.linhas) + ' linhas lidas.' : 'Escolha o arquivo exportado do sistema (.xlsx, .xls ou .csv). Pode ter um ou vários dias; quem já está na base não é duplicado.'))}</p>
    ${corpo}
    <div class="up-f"><button type="button" class="btn ghost" id="up-file-b">${UP.nome ? 'Escolher outro arquivo' : 'Escolher arquivo'}</button><button type="button" class="btn ghost" id="up-cancel">Fechar</button>
    ${UP.res ? '' : `<button type="button" class="btn yellow" id="up-ok" ${!UP.dados || !CFG || UP.enviando ? 'disabled' : ''}>${UP.enviando ? 'Lançando…' : 'Lançar pacientes'}</button>`}</div>
    <input id="up-file" type="file" accept=".xlsx,.xls,.csv" hidden></div>`;
}
// cabeçalhos aceitos (sem acento, ponto, espaço ou sinais) → nome padrão usado no painel
const chaveCab = c => String(c ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const CAB_ALIAS = {
  CODAGE: 'CÓD.AGE', CODAGEND: 'CÓD.AGE', CODAGENDAMENTO: 'CÓD.AGE',
  DATAHORARIO: 'DATA + HORÁRIO', DATAHORA: 'DATA + HORÁRIO', DTHRAGE: 'DATA + HORÁRIO', DTHRAGEND: 'DATA + HORÁRIO', DTHRAGENDAMENTO: 'DATA + HORÁRIO', DATAHRAGE: 'DATA + HORÁRIO', DTHORAAGE: 'DATA + HORÁRIO',
  UNID: 'UNID', UNIDADE: 'UNID', GRUPOCONV: 'GRUPOCONV.', GRUPOCONVENIO: 'GRUPOCONV.', CONVENIO: 'CONVÊNIO', MEDICO: 'MÉDICO',
  ESPECIALIDADE: 'ESPECIALIDADE', STATUS: 'STATUS', STATUSAGE: 'STATUS', STATUSAGENDA: 'STATUS', PACIENTE: 'PACIENTE', CELULAR: 'CELULAR', PLANO: 'PLANO'
};
function lerArquivo(f) {
  UP = {aberto: true, nome: f.name, file: f, dados: null, linhas: 0, novos: null, enviando: false, msg: 'Lendo ' + f.name + '…', res: null}; render();
  const rd = new FileReader(), csv = /\.csv$/i.test(f.name);
  rd.onload = ev => {
    try {
      if (!window.XLSX) throw new Error('o leitor de planilhas não carregou; recarregue a página');
      const wb = csv ? XLSX.read(ev.target.result, {type: 'string', raw: true}) : XLSX.read(new Uint8Array(ev.target.result), {type: 'array'});
      const rows = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], {header: 1, raw: true, defval: ''});
      rows.slice(0, 30).forEach(r => r.forEach((c, j) => { const k = CAB_ALIAS[chaveCab(c)]; if (k) r[j] = k; }));   // nomes de coluna variam entre relatórios
      const h = rows.findIndex(r => r.some(c => N(c) === 'CÓD.AGE'));
      if (h < 0) throw new Error('não achei a coluna "Cód.Age"; confira se é a listagem de agendamentos do sistema');
      const cd = rows[h].findIndex(c => N(c) === 'DATA + HORÁRIO');
      for (let i = h + 1; i < rows.length; i++) { const v = rows[i][cd];   // data do Excel chega como número
        if (cd >= 0 && typeof v === 'number') { const d = XLSX.SSF.parse_date_code(v); rows[i][cd] = `${pad2(d.d)}/${pad2(d.m)}/${d.y} ${pad2(d.H)}:${pad2(d.M)}`; } }
      UP.dados = rows.slice(h).filter(r => r.some(c => String(c).trim() !== '')); UP.linhas = Math.max(0, UP.dados.length - 1); UP.msg = ''; render();
    } catch (e) { UP.msg = '!Não consegui ler o arquivo: ' + (e.message || e); UP.dados = null; render(); }
  };
  csv ? rd.readAsText(f) : rd.readAsArrayBuffer(f);
}
const idx = () => { const cab = UP.dados[0].map(N), ix = {}; CATS.forEach(k => ix[k] = cab.indexOf(COLS[k]));
  ['CÓD.AGE', 'DATA + HORÁRIO', 'PACIENTE', 'CELULAR', 'PLANO'].forEach(k => ix[k] = cab.indexOf(k)); return ix; };
function analisar() {   // valores do arquivo que ainda não existem nos parâmetros
  const ix = idx(), nv = {}; CATS.forEach(k => nv[k] = {});
  for (let i = 1; i < UP.dados.length; i++) { const r = UP.dados[i];
    CATS.forEach(k => { if (ix[k] < 0) return; const v = N(r[ix[k]]); if (!v || CFGmap[k][v]) return;
      const o = nv[k][v] || (nv[k][v] = {qtd: 0, inc: PADRAO_NOVO[k], det: k === 'UNIDADE' ? v : k === 'CONVENIO' ? N(r[ix.GRUPO]) : ''}); o.qtd++; }); }
  UP.novos = nv;
}
function passa(r, ix, ignorarAgenda) {   // mesma regra do banco (leads_passa), com as decisões dos valores novos
  const ok = (k, v) => { v = N(v); if (!v) return true; if (UP.novos[k][v]) return UP.novos[k][v].inc; const x = CFGmap[k][v]; return x ? x.incluir : PADRAO_NOVO[k]; };
  const u = N(r[ix.UNIDADE]); if (!u || !ok('UNIDADE', u)) return 'unidade';
  if (!N(r[ix.GRUPO]) || !ok('GRUPO', r[ix.GRUPO]) || !ok('CONVENIO', r[ix.CONVENIO])) return 'convênio';
  if (!N(r[ix.ESPECIALIDADE]) || !ok('ESPECIALIDADE', r[ix.ESPECIALIDADE])) return 'especialidade';
  if (!ok('MEDICO', r[ix.MEDICO])) return 'médico';
  if (!ignorarAgenda && !ok('AGENDA', r[ix.AGENDA])) return 'status da agenda';
  return '';
}
function previa() {
  const ix = idx(), falta = CATS.filter(k => ix[k] < 0).map(k => COLS[k]).concat(ix['CÓD.AGE'] < 0 ? ['Cód.Age'] : [], ix['DATA + HORÁRIO'] < 0 ? ['Data + Horário'] : []);
  if (falta.length) return `<p class="up-msg err">Faltam colunas no arquivo: ${esc(falta.join(', '))}</p>`;
  const por = {}, fora = {}; let ok = 0;
  for (let i = 1; i < UP.dados.length; i++) { const r = UP.dados[i], m = passa(r, ix); if (m) { fora[m] = (fora[m] || 0) + 1; continue; } ok++;
    const u = N(r[ix.UNIDADE]), nome = (UP.novos.UNIDADE[u] && UP.novos.UNIDADE[u].det) || (CFGmap.UNIDADE[u] && CFGmap.UNIDADE[u].detalhe) || u; por[nome] = (por[nome] || 0) + 1; }
  const temNovos = CATS.some(k => Object.keys(UP.novos[k]).length);
  const novos = temNovos ? `<div class="novos"><p class="note" style="margin:0"><b>Valores que aparecem pela primeira vez.</b> Marque o que deve contar; fica salvo nos parâmetros.</p>
    ${CATS.filter(k => Object.keys(UP.novos[k]).length).map(k => { const ks = Object.keys(UP.novos[k]).sort(), nm = ks.filter(v => UP.novos[k][v].inc).length;
      const itens = ks.map(v => { const o = UP.novos[k][v], id = esc(k + '|' + v);
        return `<label><input type="checkbox" data-ninc="${id}"${o.inc ? ' checked' : ''}> ${esc(v)} <span class="muted">(${nf(o.qtd)} linha${o.qtd > 1 ? 's' : ''}${k === 'CONVENIO' && o.det ? ' · ' + esc(o.det) : ''})</span>${k === 'UNIDADE' ? ` nome: <input class="nome" data-ndet="${id}" value="${esc(o.det)}" aria-label="Nome da unidade ${esc(v)}">` : ''}</label>`; }).join('');
      const cab = `<b>${CAT_NOME[k]}</b> <span class="muted">${ks.length} novo${ks.length > 1 ? 's' : ''} · ${nm} marcado${nm === 1 ? '' : 's'}</span>`;
      return ks.length > 8 ? `<details class="grp" data-nv="${k}"${ABERTO[k] ? ' open' : ''}><summary>${cab}</summary>${itens}</details>` : `<div class="grp"><div>${cab}</div>${itens}</div>`; }).join('')}</div>` : '';
  return `${novos}<p class="up-msg"><b>${nf(ok)}</b> de ${nf(UP.linhas)} linhas passam nos parâmetros${Object.keys(fora).length ? ' · ficam de fora: ' + Object.keys(fora).map(k => k + ' ' + nf(fora[k])).join(', ') : ''}. Quem já está na base não entra de novo.</p>
    <div class="scroll"><table class="up-tab-t"><thead><tr><th>Unidade</th><th class="n">Linhas que passam</th></tr></thead><tbody>${Object.keys(por).sort().map(u => `<tr><td>${esc(u)}</td><td class="n">${nf(por[u])}</td></tr>`).join('')}</tbody></table></div>`;
}
async function lancar() {
  const ix = idx();
  const valores = [];
  CATS.forEach(k => { const vistos = new Set(); for (let i = 1; i < UP.dados.length; i++) { const v = N(UP.dados[i][ix[k]]); if (v) vistos.add(v); }
    vistos.forEach(v => { const o = UP.novos[k][v]; valores.push(o ? {cat: k, v, inc: o.inc, det: o.det || ''} : {cat: k, v}); }); });
  const linhas = [];
  for (let i = 1; i < UP.dados.length; i++) {
    const r = UP.dados[i]; if (passa(r, ix, true)) continue;      // manda também os que só caem pela agenda, para atualizar cancelados
    const cod = String(r[ix['CÓD.AGE']] ?? '').trim().replace(/\.0$/, ''); if (!cod) continue;
    const m = String(r[ix['DATA + HORÁRIO']] ?? '').match(/(\d{1,2})\/(\d{1,2})\/(\d{2,4})(?:\D+(\d{1,2}):(\d{2}))?/);
    if (!m) continue;
    const ano = m[3].length === 2 ? '20' + m[3] : m[3];
    linhas.push({cod, unid: N(r[ix.UNIDADE]), data: ano + '-' + pad2(m[2]) + '-' + pad2(m[1]), hora: m[4] ? pad2(m[4]) + ':' + m[5] : '',
      pac: String(r[ix.PACIENTE] ?? '').trim(), cel: ix.CELULAR >= 0 ? String(r[ix.CELULAR] ?? '').replace(/\.0$/, '').trim() : '',
      grupo: N(r[ix.GRUPO]), conv: N(r[ix.CONVENIO]), plano: ix.PLANO >= 0 ? N(r[ix.PLANO]) : '', med: N(r[ix.MEDICO]), esp: N(r[ix.ESPECIALIDADE]), agenda: N(r[ix.AGENDA])});
  }
  UP.enviando = true; render();
  try {
    let up = null, novos = 0, agenda = 0;
    for (let i = 0; i < Math.max(1, linhas.length); i += 400) {
      const {data, error} = await sb.rpc('leads_importar', {arquivo: UP.nome, linhas: linhas.slice(i, i + 400), valores: i ? [] : valores, upload_id: up});
      if (error) throw error;
      up = data.upload_id; novos += data.novos; agenda += data.agenda;
      UP.msg = `Lançando… ${nf(Math.min(i + 400, linhas.length))} de ${nf(linhas.length)}`; render();
    }
    UP.res = {novos, agenda, repetidos: linhas.length - novos}; UP.msg = UP.nome + ': ' + nf(UP.linhas) + ' linhas lidas.';
    toast(nf(novos) + ' pacientes lançados'); CFG = null; limparCache(); DIA.chave = null;
  } catch (e) { erro(e, 'lançar a listagem'); }
  UP.enviando = false; render();
}

/* =====================================================================
   PERÍODO (seletor) — painel e estatísticas
   ===================================================================== */
const MESES = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];
const ICAL = '<svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><rect x="1.5" y="3" width="13" height="11.5" rx="2" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M1.5 6.5h13M5 1.5v3M11 1.5v3" stroke="currentColor" stroke-width="1.4" fill="none"/></svg>';
function presets() { const H = fromISO(hojeSP()), y = H.getFullYear(), m = H.getMonth(), dow = (H.getDay() + 6) % 7, seg = new Date(y, m, H.getDate() - dow);
  return [['Hoje', H, H], ['Esta semana', seg, H], ['Semana passada', new Date(y, m, seg.getDate() - 7), new Date(y, m, seg.getDate() - 1)],
    ['Este mês', new Date(y, m, 1), new Date(y, m + 1, 0)], ['Mês passado', new Date(y, m - 1, 1), new Date(y, m, 0)], ['Últimos 30 dias', new Date(y, m, H.getDate() - 29), H],
    ['Últimos 3 meses', new Date(y, m - 2, 1), new Date(y, m + 1, 0)], ['Este ano', new Date(y, 0, 1), new Date(y, 11, 31)]]; }
function picker(id, kI, kF) {
  const open = ST.pk === id; let pop = '';
  if (open) {
    const base = ST.pkMes || fromISO(ST[kI]), y = base.getFullYear(), m = base.getMonth();
    const first = new Date(y, m, 1), start = new Date(y, m, 1 - ((first.getDay() + 6) % 7));
    const a = ST.pkSel || ST[kI], b = ST.pkSel ? null : ST[kF]; let cells = '';
    for (let i = 0; i < 42; i++) { const d = new Date(start.getFullYear(), start.getMonth(), start.getDate() + i), x = toISO(d);
      const cls = [d.getMonth() !== m ? 'out' : '', (x === a || x === b) ? 'ed' : '', (b && x > a && x < b) ? 'in' : '', x === hojeSP() ? 'hj' : ''].join(' ');
      cells += `<button type="button" class="${cls}" data-dp-day="${x}" aria-label="${d.getDate()} de ${MESES[d.getMonth()]}">${d.getDate()}</button>`; }
    pop = `<div class="dp-pop" role="dialog" aria-label="Escolher período"><div class="dp-pre">${presets().map((p, i) => `<button type="button" data-dp-pre="${i}">${p[0]}</button>`).join('')}</div>
      <div class="dp-cal"><div class="dp-head"><button type="button" data-dp-nav="-1" aria-label="Mês anterior">‹</button><span>${MESES[m]} ${y}</span><button type="button" data-dp-nav="1" aria-label="Próximo mês">›</button></div>
      <div class="dp-grid">${['seg', 'ter', 'qua', 'qui', 'sex', 'sáb', 'dom'].map(d => `<b>${d}</b>`).join('')}${cells}</div>
      <p class="note" style="margin:0">${ST.pkSel ? 'Agora clique no dia final.' : 'Clique no dia inicial e depois no final.'}</p></div></div>`;
  }
  return `<div class="dp" data-dp="${id}" data-ki="${kI}" data-kf="${kF}"><span>Período</span>
    <button type="button" class="dp-btn" aria-expanded="${open}" data-dp-toggle="1"><span>${br(ST[kI])} – ${br(ST[kF])}</span>${ICAL}</button>${pop}</div>`;
}
document.addEventListener('click', e => {
  const t = e.target.closest('[data-dp-toggle],[data-dp-day],[data-dp-nav],[data-dp-pre]'), box = e.target.closest('.dp');
  if (!t) { if (ST.pk && !box) { ST.pk = ST.pkSel = ST.pkMes = null; render(); } return; }
  const kI = box.dataset.ki, kF = box.dataset.kf, id = box.dataset.dp;
  if (t.dataset.dpToggle) { ST.pk = ST.pk === id ? null : id; ST.pkSel = ST.pkMes = null; render(); return; }
  if (t.dataset.dpNav) { const b = ST.pkMes || fromISO(ST[kI]); ST.pkMes = new Date(b.getFullYear(), b.getMonth() + Number(t.dataset.dpNav), 1); render(); return; }
  if (t.dataset.dpPre) { const p = presets()[+t.dataset.dpPre]; ST[kI] = toISO(p[1]); ST[kF] = toISO(p[2]); ST.pk = ST.pkSel = ST.pkMes = null; render(); return; }
  if (t.dataset.dpDay) { const x = t.dataset.dpDay; if (!ST.pkSel) { ST.pkSel = x; ST.pkMes = fromISO(x); render(); return; }
    [ST[kI], ST[kF]] = [ST.pkSel, x].sort(); ST.pk = ST.pkSel = ST.pkMes = null; render(); }
});
document.addEventListener('keydown', e => { if (e.key === 'Escape' && ST.pk) { ST.pk = ST.pkSel = null; render(); } });

const cache = {};
function limparCache() { for (const k in cache) delete cache[k]; }
function periodo(ini, fim) {
  const k = ini + '|' + fim;
  if (cache[k] && cache[k].dados) return cache[k].dados;
  if (!cache[k]) { cache[k] = {};
    todas(() => sb.from('leads_vw').select('unidade_cod,data,medico,especialidade,quem_abordou,status_venda').eq('conta', true).gte('data', ini).lte('data', fim).order('id'))
      .then(rows => { cache[k].dados = rows.map(r => ({unid: nomeU(r.unidade_cod), data: fromISO(r.data), med: r.medico || '', esp: r.especialidade || '', quem: N(r.quem_abordou), status: r.status_venda || ''})); render(); })
      .catch(e => { delete cache[k]; erro(e, 'carregar o período'); }); }
  return null;
}

/* ---------- 2 · PAINEL ---------- */
function painel() {
  const L = periodo(ST.painelIni, ST.painelFim);
  const fil = `<div class="filters">${picker('p', 'painelIni', 'painelFim')}</div>`;
  if (!L) return `<h1>Painel de conversão</h1>${fil}${aguarde}`;
  const U = UNIDS.map(u => u.nome), por = Object.fromEntries(U.map(u => [u, novo()])), tot = novo();
  L.forEach(l => { if (!por[l.unid]) return; soma(por[l.unid], l); soma(tot, l); });
  const tiles = [['Leads', nf(tot.total), 'no período', ''], ['Classificados', nf(tot.total - tot.sem), pct(pree(tot)) + ' preenchido', ''], ['Conversão', nf(tot.bloco['CONVERSÃO'] || 0), 'venda total ou parcial', 'good'],
    ['Em aberto', nf(tot.bloco['EM ABERTO'] || 0), 'link, data futura, orçamento', 'pend'], ['Perda real', nf(tot.bloco['PERDA REAL'] || 0), 'SUS, outro local, financeiro…', 'loss'], ['% conversão', pct(conv(tot)), 'meta da rede', '']]
    .map(([k, v, s, cl]) => `<div class="tile ${cl}"><span class="k">${k}</span><span class="v">${v}</span><span class="s">${s}</span></div>`).join('');
  const row = (n, c, cls) => ({cls, v: [esc(n), nf(c.total), ...BLOCOS.map(x => nf(c.bloco[x] || 0)), nf(c.sem), pct(pree(c)), pct(conv(c))]});
  return `<h1>Painel de conversão</h1>${fil}<section class="tiles">${tiles}</section>
  <section class="panel"><h2>Uma linha por unidade</h2>
  ${table(['Unidade', 'Leads', ...BLOCOS, 'Sem status', '% preenchido', '% conversão'], [...U.map(u => row(u, por[u])), row('TOTAL', tot, 'tot')])}
  <p class="note">% conversão = CONVERSÃO ÷ (CONVERSÃO + EM ABERTO + PERDA REAL + FALHA INTERNA). SEM CRITÉRIO e sem status ficam fora do cálculo.</p></section>`;
}

/* ---------- 3 · ESTATÍSTICAS ---------- */
const chaveP = d => { if (ST.evol === 'DIA') return toISO(d); if (ST.evol === 'SEMANA') { const x = new Date(d.getFullYear(), d.getMonth(), d.getDate()); x.setDate(x.getDate() - ((x.getDay() + 6) % 7)); return toISO(x); } return toISO(d).slice(0, 7); };
const rotulo = k => { const p = k.split('-'); return ST.evol === 'MÊS' ? p[1] + '/' + p[0] : (ST.evol === 'SEMANA' ? 'Semana de ' : '') + p[2] + '/' + p[1] + '/' + p[0]; };
function estat() {
  const L = periodo(ST.ini, ST.fim), U = UNIDS.map(u => u.nome);
  const opt = (arr, v) => arr.map(x => `<option${x === v ? ' selected' : ''}>${esc(x)}</option>`).join('');
  const ESPS = L ? [...new Set(L.map(l => l.esp).filter(Boolean))].sort() : [];
  const fil = `<div class="filters">${picker('f', 'ini', 'fim')}
    <label for="f-unid">Unidade<select id="f-unid">${opt(['TODAS', ...U], ST.unid)}</select></label>
    <label for="f-esp">Especialidade<select id="f-esp">${opt(['TODAS', ...ESPS], ST.esp)}</select></label>
    <label for="f-evol">Evolução por<select id="f-evol">${opt(['MÊS', 'SEMANA', 'DIA'], ST.evol)}</select></label></div>`;
  if (!L) return `<h1>Estatísticas</h1>${fil}${aguarde}`;
  const g = novo(), pu = Object.fromEntries(U.map(u => [u, novo()])), pp = {}, pq = {}, pe = {}, pm = {};
  const add = (m, k, l) => { k = k || '(em branco)'; (m[k] = m[k] || novo()); soma(m[k], l); };
  L.forEach(l => { if (ST.esp !== 'TODAS' && l.esp !== ST.esp) return; if (pu[l.unid]) soma(pu[l.unid], l); if (ST.unid !== 'TODAS' && l.unid !== ST.unid) return;
    soma(g, l); add(pp, chaveP(l.data), l); add(pq, l.quem, l); add(pe, l.esp, l); add(pm, l.med, l); });
  const cl = g.total - g.sem, max = Math.max(1, ...STATUS.map(s => g.status[s[0]] || 0));
  const tot = s => U.reduce((a, u) => a + (pu[u].status[s] || 0), 0);
  const tu = novo(); U.forEach(u => { const c = pu[u]; tu.total += c.total; tu.sem += c.sem; for (const k in c.bloco) tu.bloco[k] = (tu.bloco[k] || 0) + c.bloco[k]; });
  const clu = u => pu[u].total - pu[u].sem, clt = U.reduce((a, u) => a + clu(u), 0);
  const s14 = (STATUS.find(s => s[0].startsWith('14 -')) || [''])[0], s2 = (STATUS.find(s => s[0].startsWith('2 -')) || [''])[0];
  const rank = (m, nome) => { const ks = Object.keys(m).sort((x, y) => m[y].total - m[x].total);
    return table([nome, 'Leads', 'Classificados', 'CONVERSÃO', 'EM ABERTO', 'PERDA REAL', 'Não abordado (14)', 'Sem pedido (2)', '% preenchido', '% conversão'],
      ks.map(k => { const c = m[k]; return {v: [esc(k), nf(c.total), nf(c.total - c.sem), nf(c.bloco['CONVERSÃO'] || 0), nf(c.bloco['EM ABERTO'] || 0), nf(c.bloco['PERDA REAL'] || 0), nf(c.status[s14] || 0), nf(c.status[s2] || 0), pct(pree(c)), pct(conv(c))]}; }), {tall: ks.length > 14}); };
  const tiles = [['Leads', nf(g.total)], ['Classificados', nf(cl)], ['Sem status', nf(g.sem)], ['% preenchido', pct(pree(g))], ['% conversão', pct(conv(g))]]
    .map(([k, v]) => `<div class="tile"><span class="k">${k}</span><span class="v">${v}</span></div>`).join('');
  return `<h1>Estatísticas</h1>${fil}<section class="tiles">${tiles}</section>
  <div class="legend">${BLOCOS.map(b => `<span><i style="background:${COR[b]}"></i>${b}</span>`).join('')}</div>
  <section class="grid2"><div class="panel"><h2>1. Por motivo (status)</h2>
    ${table(['Status', 'Bloco', 'Pacientes', '% dos classificados'], [...STATUS.map(([s, b]) => ({cls: CLS[b], v: [esc(s), b, nf(g.status[s] || 0), pct(cl ? (g.status[s] || 0) / cl : 0)]})), {v: ['SEM STATUS', '', nf(g.sem), '']}])}</div>
    <div class="panel"><h2>Pacientes por motivo</h2><div class="bars">${STATUS.map(([s, b]) => { const v = g.status[s] || 0; return `<div class="bar"><span class="lab" title="${esc(s)}">${esc(s)}</span><span class="trk"><span class="fill" style="width:${v / max * 100}%;background:${COR[b] || '#8a96a8'}"></span></span><span class="v">${nf(v)}</span></div>`; }).join('')}</div>
    <h2 style="margin-top:16px">2. Por bloco</h2>${table(['Bloco', 'Pacientes', '% dos classificados'], BLOCOS.map(b => ({cls: CLS[b], v: [b, nf(g.bloco[b] || 0), pct(cl ? (g.bloco[b] || 0) / cl : 0)]})))}</div></section>
  <section class="panel"><h2>3. Motivo × unidade (quantidade)</h2>
    ${table(['Status', ...U, 'TOTAL'], [...STATUS.map(([s, b]) => ({cls: CLS[b], v: [esc(s), ...U.map(u => nf(pu[u].status[s] || 0)), nf(tot(s))]})),
      {cls: 'tot', v: ['SEM STATUS', ...U.map(u => nf(pu[u].sem)), nf(tu.sem)]}, {cls: 'tot', v: ['TOTAL DE LEADS', ...U.map(u => nf(pu[u].total)), nf(tu.total)]},
      {cls: 'tot', v: ['% PREENCHIDO', ...U.map(u => pct(pree(pu[u]))), pct(pree(tu))]}, {cls: 'tot', v: ['% CONVERSÃO', ...U.map(u => pct(conv(pu[u]))), pct(conv(tu))]}])}
    <p class="note">Esta tabela ignora o filtro de unidade.</p></section>
  <section class="panel"><h2>4. Motivo × unidade (% dos classificados)</h2>
    ${table(['Status', ...U, 'TOTAL'], STATUS.map(([s, b]) => ({cls: CLS[b], v: [esc(s), ...U.map(u => pct(clu(u) ? (pu[u].status[s] || 0) / clu(u) : 0)), pct(clt ? tot(s) / clt : 0)]})))}</section>
  <section class="panel"><h2>5. Evolução por ${ST.evol.toLowerCase()}</h2>
    ${table(['Período', 'Leads', ...BLOCOS, 'Sem status', '% preenchido', '% conversão'], Object.keys(pp).sort().map(k => { const c = pp[k]; return {v: [rotulo(k), nf(c.total), ...BLOCOS.map(b => nf(c.bloco[b] || 0)), nf(c.sem), pct(pree(c)), pct(conv(c))]}; }), {tall: true})}</section>
  <section class="panel"><h2>6. Por quem abordou</h2>${rank(pq, 'Quem abordou')}</section>
  <section class="panel"><h2>7. Por especialidade</h2>${rank(pe, 'Especialidade')}</section>
  <section class="panel"><h2>8. Por médico</h2>${rank(pm, 'Médico')}</section>`;
}

/* ---------- 4 · PARÂMETROS ---------- */
let CFG = null, CFGmap = null, cfgPedido = false;
const PEND = {};                       // "CAT|VALOR" -> {incluir?, detalhe?}
const PS = {cat: 'UNIDADE', busca: '', ver: 'TODOS', salvando: false};
async function pedirCfg() {
  if (CFG || cfgPedido) return; cfgPedido = true;
  try {
    const [p, q] = await Promise.all([todas(() => sb.from('leads_parametro').select('*').order('categoria').order('valor')), sb.rpc('leads_contagem')]);
    if (q.error) throw q.error;
    const qtd = {}; (q.data || []).forEach(r => qtd[r.categoria + '|' + r.valor] = r.qtd);
    CFG = {}; CFGmap = {}; CATS.forEach(k => { CFG[k] = []; CFGmap[k] = {}; });
    p.forEach(r => { if (!CFG[r.categoria]) return; r.qtd = qtd[r.categoria + '|' + r.valor] || 0; CFG[r.categoria].push(r); CFGmap[r.categoria][r.valor] = r; });
  } catch (e) { erro(e, 'carregar os parâmetros'); }
  cfgPedido = false; render();
}
function ef(cat, v) { const o = CFGmap[cat][v] || {valor: v, incluir: false, detalhe: ''}, p = PEND[cat + '|' + v] || {};
  return {v, inc: 'incluir' in p ? p.incluir : o.incluir, det: 'detalhe' in p ? p.detalhe : (o.detalhe || ''), qtd: o.qtd || 0, visto: o.visto || '', mud: !!PEND[cat + '|' + v]}; }
function mexe(cat, v, campo, valor) { const k = cat + '|' + v, o = CFGmap[cat][v] || {}, p = PEND[k] || {}; p[campo] = valor;
  if ((!('incluir' in p) || p.incluir === o.incluir) && (!('detalhe' in p) || p.detalhe === (o.detalhe || ''))) delete PEND[k]; else PEND[k] = p; }
const nPend = () => Object.keys(PEND).length;
const grupoInc = g => { g = N(g); if (!g || !CFGmap.GRUPO[g]) return true; return ef('GRUPO', g).inc; };
function listaCat() {
  const cat = PS.cat, b = N(PS.busca);
  let L = CFG[cat].map(x => ef(cat, x.valor));
  if (b) L = L.filter(x => x.v.includes(b) || N(x.det).includes(b));
  if (PS.ver === 'INCLUÍDOS') L = L.filter(x => x.inc); else if (PS.ver === 'FORA') L = L.filter(x => !x.inc);
  if (cat === 'CONVENIO') L.sort((a, c) => (a.det || '').localeCompare(c.det || '', 'pt-BR') || a.v.localeCompare(c.v, 'pt-BR'));
  else if (cat !== 'UNIDADE') L.sort((a, c) => (c.qtd - a.qtd) || a.v.localeCompare(c.v, 'pt-BR'));
  return L;
}
function parametros() {
  if (!CFG) { pedirCfg(); return '<h1>Parâmetros</h1>' + aguarde; }
  const cat = PS.cat, L = listaCat();
  const cont = k => { const t = CFG[k].map(x => ef(k, x.valor)); return `${t.filter(x => x.inc).length}/${t.length}`; };
  const extraCab = cat === 'UNIDADE' ? ['Nome que aparece'] : cat === 'CONVENIO' ? ['Grupo'] : [];
  const linhas = L.map(x => { const id = esc(cat + '|' + x.v);
    const extra = cat === 'UNIDADE' ? `<td><input class="nome" data-pdet="${id}" value="${esc(x.det)}" aria-label="Nome da unidade ${esc(x.v)}"></td>`
      : cat === 'CONVENIO' ? `<td>${esc(x.det || '—')}${x.det && !grupoInc(x.det) ? '<span class="tag">grupo fora</span>' : ''}</td>` : '';
    return `<tr class="${x.inc ? '' : 'off'}${x.mud ? ' mud' : ''}"><td class="ck"><input type="checkbox" data-pinc="${id}"${x.inc ? ' checked' : ''} aria-label="Considerar ${esc(x.v)}"></td>
      <td class="val">${esc(x.v)}</td>${extra}<td class="n">${nf(x.qtd)}</td><td class="n">${x.visto ? br(x.visto) : '—'}</td></tr>`; }).join('');
  const nota = {UNIDADE: 'Unidade desmarcada some da tela de escolha e do painel.', GRUPO: 'Só contam pacientes de grupos marcados.',
    CONVENIO: 'Além do grupo marcado, o convênio também precisa estar marcado. Convênio novo entra marcado.', ESPECIALIDADE: 'Especialidade nova entra desmarcada até você marcar.',
    MEDICO: 'Médico novo entra marcado.', AGENDA: 'Ex.: CANCELADO e BLOQUEADO ficam de fora. Cada listagem nova atualiza o status da agenda de quem já está na base.'}[cat];
  const link = location.origin + location.pathname;
  return `<h1>Parâmetros</h1>
  <section class="panel"><h2>Link das recepções</h2>
    <div class="urlbox"><code>${esc(link)}</code><button type="button" class="btn" data-copiar="${esc(link)}">Copiar</button></div>
    <p class="note">Todas as unidades usam o mesmo link e escolhem a unidade ao abrir. Para abrir direto numa unidade, acrescente <b>?u=</b> e o código, por exemplo <b>?u=CENT</b>.</p></section>
  <section class="panel sec"><h2>O que conta como lead</h2>
    <div class="chips" role="group" aria-label="Categoria">${CATS.map(k => `<button type="button" data-pcat="${k}" aria-pressed="${k === cat}">${CAT_NOME[k]}<b>${cont(k)}</b></button>`).join('')}</div>
    <div class="filters"><label for="p-busca">Buscar<input type="search" id="p-busca" value="${esc(PS.busca)}" style="width:20em"></label>
      <label for="p-ver">Mostrar<select id="p-ver">${['TODOS', 'INCLUÍDOS', 'FORA'].map(o => `<option${o === PS.ver ? ' selected' : ''}>${o}</option>`).join('')}</select></label>
      <div class="actions"><button type="button" class="btn" data-ptodos="1">Marcar os ${nf(L.length)} da lista</button><button type="button" class="btn" data-ptodos="0">Desmarcar os da lista</button></div></div>
    <p class="note" style="margin:0">${nota}</p>
    <div class="scroll tall" data-ks="plist"><table><thead><tr><th>✓</th><th>${CAT_UM[cat]}</th>${extraCab.map(c => `<th>${c}</th>`).join('')}<th class="n">Leads 90 dias</th><th class="n">Visto por último</th></tr></thead>
    <tbody>${linhas || '<tr><td colspan="6" class="vazio">Nada encontrado.</td></tr>'}</tbody></table></div>
    <p class="note" style="margin:0">Desmarcar tira também os pacientes que já estão na base (não apaga, só deixa de contar). Marcar algo que estava fora vale a partir da próxima listagem: para trazer pacientes de dias já enviados, suba o arquivo daqueles dias de novo.</p>
    ${nPend() ? `<div class="pbar"><span><b>${nPend()}</b> alteraç${nPend() > 1 ? 'ões' : 'ão'} sem salvar</span><span style="display:flex;gap:8px"><button type="button" class="btn ghost" id="p-desfaz">Descartar</button><button type="button" class="btn yellow" id="p-salva" ${PS.salvando ? 'disabled' : ''}>${PS.salvando ? 'Salvando…' : 'Salvar parâmetros'}</button></span></div>` : ''}
  </section>`;
}
async function salvarParams() {
  PS.salvando = true; render();
  const linhas = Object.keys(PEND).map(k => { const i = k.indexOf('|'), cat = k.slice(0, i), v = k.slice(i + 1), e = ef(cat, v);
    return {categoria: cat, valor: v, incluir: e.inc, detalhe: e.det || null}; });
  const {error} = await sb.from('leads_parametro').upsert(linhas, {onConflict: 'categoria,valor'});
  PS.salvando = false;
  if (error) { erro(error, 'salvar os parâmetros'); render(); return; }
  for (const k in PEND) delete PEND[k];
  CFG = null; limparCache(); DIA.chave = null; toast('Parâmetros salvos');
  try { await carregarBasicos(); } catch (e) {}
  render();
}

/* =====================================================================
   ROTAS E DESENHO
   ===================================================================== */
const vista = () => { const h = location.hash; return h === '#painel' ? 'painel' : h === '#estatisticas' ? 'estat' : h === '#parametros' ? 'param' : h === '#login' ? 'login' : 'dia'; };
function route() {
  let v = vista();
  if (ADMIN && v === 'login' && !RECUPERANDO) { history.replaceState(null, '', '#dia'); v = 'dia'; }
  if (!ADMIN && ['painel', 'estat', 'param'].includes(v)) { DEPOIS = location.hash; $('lg-why').textContent = 'Esta área é só para o administrador. Entre para continuar.'; v = 'login'; }
  else if (!ADMIN && v === 'login') { DEPOIS = '#dia'; $('lg-why').textContent = 'Entre para subir a listagem, escolher os parâmetros e ver o painel e as estatísticas.'; }
  if (RECUPERANDO) v = 'login';
  $('view-login').hidden = v !== 'login'; $('view-app').hidden = v === 'login';
  [['dia', 'tab-dia'], ['painel', 'tab-painel'], ['estat', 'tab-estat'], ['param', 'tab-param']].forEach(([k, id]) => { const t = $(id); if (k === v) t.setAttribute('aria-current', 'page'); else t.removeAttribute('aria-current'); });
  if (v === 'login') { setTimeout(() => (RECUPERANDO ? $('lg-pass') : $('lg-email')).focus(), 0); return; }
  render();
}
addEventListener('hashchange', route);
let PRONTO = false;
function render() {
  if (!PRONTO) return;
  const s = $('view-app'), v = vista();
  if (v === 'login') return;
  const keep = {}; s.querySelectorAll('[data-ks]').forEach(e => keep[e.dataset.ks] = e.scrollTop);
  const ae = document.activeElement, aid = ae && ae.id && s.contains(ae) ? ae.id : null, sel = aid && ae.selectionStart != null ? ae.selectionStart : null;
  s.innerHTML = v === 'painel' && ADMIN ? painel() : v === 'estat' && ADMIN ? estat() : v === 'param' && ADMIN ? parametros() : dia();
  s.querySelectorAll('[data-ks]').forEach(e => { if (keep[e.dataset.ks]) e.scrollTop = keep[e.dataset.ks]; });
  if (aid) { const e = $(aid); if (e) { e.focus(); if (sel != null && e.setSelectionRange) try { e.setSelectionRange(sel, sel); } catch (x) {} } }
  estado();
}
// eventos da área principal (delegados, sobrevivem ao redesenho)
const app = $('view-app');
app.addEventListener('click', e => {
  const b = e.target.closest('button'); if (!b) return;
  if (b.dataset.uni) { ST.unidade = b.dataset.uni; try { localStorage.setItem('leads-unidade', ST.unidade); } catch (x) {} DIA.chave = null; render(); return; }
  if (b.id === 'btn-trocar') { ST.unidade = null; try { localStorage.removeItem('leads-unidade'); } catch (x) {} render(); return; }
  if (b.id === 'd-ant' || b.id === 'd-prox') { ST.dataDia = somaDias(ST.dataDia, b.id === 'd-ant' ? -1 : 1); DIA.chave = null; render(); return; }
  if (b.id === 'd-hoje') { ST.dataDia = hojeSP(); DIA.chave = null; render(); return; }
  if (b.id === 'btn-up') { UP.aberto = true; render(); if (!UP.dados) $('up-file').click(); return; }
  if (b.id === 'up-file-b') { $('up-file').value = ''; $('up-file').click(); return; }
  if (b.id === 'up-cancel') { if (UP.res) DIA.chave = null; UP = {aberto: false}; render(); return; }
  if (b.id === 'up-ok') { lancar(); return; }
  if (b.dataset.copiar) { navigator.clipboard.writeText(b.dataset.copiar).then(() => toast('Link copiado'), () => toast('Copie o link manualmente')); return; }
  if (b.dataset.pcat) { PS.cat = b.dataset.pcat; PS.busca = ''; render(); return; }
  if (b.dataset.ptodos) { const on = b.dataset.ptodos === '1'; listaCat().forEach(x => mexe(PS.cat, x.v, 'incluir', on)); render(); return; }
  if (b.id === 'p-desfaz') { for (const k in PEND) delete PEND[k]; render(); return; }
  if (b.id === 'p-salva') { salvarParams(); return; }
});
const sep = x => { const i = x.indexOf('|'); return [x.slice(0, i), x.slice(i + 1)]; };
app.addEventListener('change', e => {
  const el = e.target;
  if (el.id === 'up-file') { if (el.files[0]) lerArquivo(el.files[0]); return; }
  if (el.dataset.id) { if (!podeEditar()) return; const l = DIA.linhas.find(x => x.id === +el.dataset.id); if (!l) return; l[el.dataset.f] = el.value; salvar(l); if (el.tagName === 'SELECT') render(); return; }
  if (el.id === 'f-unid-dia') { ST.unidade = el.value; try { localStorage.setItem('leads-unidade', el.value); } catch (x) {} DIA.chave = null; render(); return; }
  if (el.id === 'f-med' || el.id === 'f-esp') { ST[el.id === 'f-med' ? 'fMed' : 'fEsp'] = el.value; render(); return; }
  if (el.id === 'f-data') { if (el.value) { ST.dataDia = el.value; DIA.chave = null; render(); } return; }
  if (el.id === 'f-unid') { ST.unid = el.value; render(); return; }
  if (el.id === 'f-esp') { ST.esp = el.value; render(); return; }
  if (el.id === 'f-evol') { ST.evol = el.value; render(); return; }
  if (el.id === 'p-ver') { PS.ver = el.value; render(); return; }
  if (el.dataset.pinc) { const [k, v] = sep(el.dataset.pinc); mexe(k, v, 'incluir', el.checked); render(); return; }
  if (el.dataset.pdet) { const [k, v] = sep(el.dataset.pdet); mexe(k, v, 'detalhe', N(el.value)); render(); return; }
  if (el.dataset.ninc) { const [k, v] = sep(el.dataset.ninc); UP.novos[k][v].inc = el.checked; render(); return; }
  if (el.dataset.ndet) { const [k, v] = sep(el.dataset.ndet); UP.novos[k][v].det = N(el.value) || v; render(); return; }
});
app.addEventListener('input', e => {
  if (e.target.id === 'f-busca') { ST.busca = e.target.value; render(); }
  if (e.target.id === 'p-busca') { PS.busca = e.target.value; render(); }
});
app.addEventListener('toggle', e => { if (e.target.dataset && e.target.dataset.nv) ABERTO[e.target.dataset.nv] = e.target.open; }, true);
app.addEventListener('focusout', () => setTimeout(() => { if (precisa && !ocupado()) { precisa = false; render(); } }, 50));

// relógio: desce quem completou há 1 minuto e atualiza a contagem
let precisa = false, jaDesceu = {};
setInterval(() => {
  if (!DIA.carregado || vista() !== 'dia') return;
  let mudou = false;
  DIA.linhas.forEach(l => { const d = desceu(l); if (!!jaDesceu[l.id] !== d) { jaDesceu[l.id] = d; mudou = true; } });
  if (mudou) { if (ocupado()) precisa = true; else { render(); return; } }
  document.querySelectorAll('[data-move]').forEach(el => { const l = DIA.linhas.find(x => x.id === +el.dataset.move); if (l && l.concl != null) el.textContent = 'desce em ' + Math.max(0, Math.ceil((ESPERA - (Date.now() - l.concl)) / 1000)) + 's'; });
}, 1000);
// a cada 30 s busca o que outros computadores da unidade preencheram
setInterval(() => { if (!document.hidden && vista() === 'dia' && ST.unidade && !UP.enviando) carregarDia(true); }, 30000);
// virou o dia com a página aberta: recarrega a lista
let HOJE_INI = hojeSP();
setInterval(() => { if (hojeSP() !== HOJE_INI) { if (ST.dataDia === HOJE_INI) { ST.dataDia = hojeSP(); DIA.chave = null; } HOJE_INI = hojeSP(); render(); } }, 60000);   // virou o dia: quem estava em hoje passa para o novo hoje

/* ---------- início ---------- */
let ADMIN_ANTES = null;
(async function iniciar() {
  try { await carregarBasicos(); } catch (e) { erro(e, 'carregar as unidades'); }
  PRONTO = true;
  sb.auth.onAuthStateChange((ev, session) => {
    if (ev === 'PASSWORD_RECOVERY') { modoRecuperar(); setTimeout(route, 0); return; }
    if (ev === 'SIGNED_OUT' || ev === 'SIGNED_IN' || ev === 'INITIAL_SESSION') setTimeout(async () => {
      if (!RECUPERANDO) await atualizarSessao(session);
      if (ADMIN_ANTES !== ADMIN) { ADMIN_ANTES = ADMIN; DIA.chave = null; limparCache(); CFG = null; if (!ADMIN) ST.dataDia = hojeSP(); }
      route();
    }, 0);
  });
})();
