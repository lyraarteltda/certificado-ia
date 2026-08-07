/**
 * Certificado IA — app.js
 * Design direction: "Onyx Medallion" (dark prestige credential).
 *
 * Turns a course creator's inputs into a print-ready CERTIFICATE OF COMPLETION that
 * renders as a designed certificate sheet (ornamental frame + corner flourishes +
 * gold medallion seal + signature line). The AI writes the official cert copy
 * (title, opening line, completion sentence, description, competências); rendering
 * is deterministic → PNG export (SVG foreignObject → canvas, SYSTEM fonts inline,
 * single-quoted font stacks per COR-045) + BATCH mode (list of students → one cert
 * each → client-side .zip, STORE method, no library per COR-037) + copy text +
 * localStorage library.
 *
 * BYOK: the user's OWN key (OpenRouter preferred, OpenAI native) — localStorage
 * only, never sent to our servers. Membership/feedback/deletion via n8n gateway.
 */
(function () {
  'use strict';

  // ================= tiny utils =================
  function $(id) { return document.getElementById(id); }
  function clean(v) { return (v == null ? '' : String(v)).replace(/\s+/g, ' ').trim(); }
  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  function slug(s) { return (clean(s) || 'certificado').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 50) || 'certificado'; }
  function toast(msg, isErr) {
    var t = $('toast'); if (!t) return;
    t.textContent = msg; t.className = 'show' + (isErr ? ' err' : '');
    clearTimeout(toast._t);
    toast._t = setTimeout(function () { t.className = ''; }, isErr ? 4200 : 2600);
  }
  function normalizeHex(h) {
    h = clean(h).replace(/^#?/, '#');
    if (/^#[0-9a-fA-F]{3}$/.test(h)) h = '#' + h[1] + h[1] + h[2] + h[2] + h[3] + h[3];
    if (!/^#[0-9a-fA-F]{6}$/.test(h)) return '';
    return h.toLowerCase();
  }
  function fmtDateBR(iso) {
    if (!iso) return '';
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(clean(iso));
    if (!m) return clean(iso);
    var meses = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];
    var d = parseInt(m[3], 10), mo = parseInt(m[2], 10) - 1, y = m[1];
    return d + ' de ' + (meses[mo] || '') + ' de ' + y;
  }

  // ================= state =================
  var currentData = null, currentOpts = null, currentLogo = null;
  var pendingLogo = null;   // data URL of chosen logo (export-safe, local only)
  var batchResults = [];    // [{ name, dataURI }] for the last batch render
  var mode = 'single';
  var wired = false;
  var LIB_KEY = 'certificadoia_library_v1';

  // ================= chip groups =================
  function chipVal(groupId) {
    var g = $(groupId); if (!g) return '';
    var a = g.querySelector('.chip.active');
    return a ? a.getAttribute('data-val') : '';
  }
  function wireChips(groupId) {
    var g = $(groupId); if (!g) return;
    function activate(chip) {
      if (g.getAttribute('data-single')) g.querySelectorAll('.chip').forEach(function (c) { c.classList.remove('active'); });
      chip.classList.toggle('active');
    }
    g.querySelectorAll('.chip').forEach(function (chip) {
      chip.addEventListener('click', function () { activate(chip); });
      chip.addEventListener('keydown', function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); activate(chip); } });
    });
  }
  function setChip(groupId, val) {
    var g = $(groupId); if (!g) return;
    var found = false;
    g.querySelectorAll('.chip').forEach(function (c) {
      var m = c.getAttribute('data-val') === val;
      c.classList.toggle('active', m); if (m) found = true;
    });
    if (!found) { var first = g.querySelector('.chip'); if (first) first.classList.add('active'); }
  }

  // ================= LLM plumbing (reused pattern, COR-034/35/32) =================
  function activeKey() { return window.ApiKeyManager ? ApiKeyManager.getActiveKey() : null; }

  function friendlyHttp(status, body) {
    var detail = '';
    try { var j = JSON.parse(body); detail = (j.error && (j.error.message || j.error)) || j.message || ''; } catch (_) {}
    if (status === 401) return 'Chave inválida ou expirada. Verifique em Gerenciar chaves.';
    if (status === 402) return 'Créditos insuficientes na sua chave. Adicione créditos ou escolha um modelo do grupo Grátis.';
    if (status === 403) {
      if (/exhausted balance|insufficient|quota|billing/i.test(detail)) return 'Créditos esgotados na sua chave. Adicione créditos ou use um modelo do grupo Grátis.';
      return 'Acesso negado pelo provedor. ' + (detail || 'Verifique permissões/faturamento da sua chave.');
    }
    if (status === 429) return 'Muitas requisições ou limite atingido. Aguarde alguns segundos e tente de novo.';
    if (status >= 500) return 'O provedor de IA está instável agora. Tente novamente em instantes.';
    return 'Erro do provedor (' + status + ')' + (detail ? ': ' + detail : '') + '.';
  }

  function fetchContent(messages, active, temperature, noReasoning) {
    var model = ApiKeyManager.getModel();
    var url, headers, body;
    if (active.service === 'openrouter') {
      url = 'https://openrouter.ai/api/v1/chat/completions';
      headers = {
        'Authorization': 'Bearer ' + active.key,
        'Content-Type': 'application/json',
        'HTTP-Referer': 'https://certificadoia.maestrosdaia.com',
        'X-Title': 'Certificado IA'
      };
      body = { model: model, messages: messages, temperature: temperature, max_tokens: 2200 };
      var isDeepSeek = model.indexOf('deepseek/') === 0;
      if (!noReasoning && !isDeepSeek) body.reasoning = { effort: 'low' };
    } else {
      url = 'https://api.openai.com/v1/chat/completions';
      headers = { 'Authorization': 'Bearer ' + active.key, 'Content-Type': 'application/json' };
      var oaModel = (model.indexOf('openai/') === 0) ? model.slice(7) : 'gpt-5.5';
      body = { model: oaModel, messages: messages, temperature: temperature, max_tokens: 2200 };
    }
    return fetch(url, { method: 'POST', headers: headers, body: JSON.stringify(body) })
      .then(function (res) {
        return res.text().then(function (txt) {
          if (!res.ok) { var e = new Error(friendlyHttp(res.status, txt)); e.status = res.status; throw e; }
          var data; try { data = JSON.parse(txt); } catch (_) { throw new Error('Resposta inesperada do provedor.'); }
          var choice = (data.choices && data.choices[0]) || {};
          var content = choice.message && choice.message.content;
          if (!content || !String(content).trim()) { var e2 = new Error('Resposta vazia do modelo.'); e2.emptyContent = true; throw e2; }
          return String(content);
        });
      });
  }
  function fetchResilient(messages, active, temperature) {
    return fetchContent(messages, active, temperature, false).catch(function (e) {
      if (e && e.emptyContent && active.service === 'openrouter') return fetchContent(messages, active, temperature, true);
      throw e;
    });
  }

  // ---------- JSON repair ladder ----------
  function stripToObject(s) {
    s = s.replace(/```json/gi, '').replace(/```/g, '');
    var i = s.indexOf('{'), j = s.lastIndexOf('}');
    if (i >= 0 && j > i) s = s.slice(i, j + 1);
    return s.trim();
  }
  function tryParse(s) { try { return JSON.parse(s); } catch (_) { return null; } }
  function repairJSON(raw) {
    var cand = stripToObject(raw);
    var out = tryParse(cand); if (out) return out;
    var c2 = cand.replace(/,(\s*[}\]])/g, '$1');
    out = tryParse(c2); if (out) return out;
    var c3 = c2.replace(/[“”]/g, '"').replace(/[‘’]/g, "'").replace(/[\x00-\x1f]+/g, ' ');
    out = tryParse(c3); if (out) return out;
    return null;
  }
  function generateJSON(messages, active) {
    return RateLimiter.executeWithLimit('certificadoia-generate', function () {
      return fetchResilient(messages, active, 0.7).then(function (text) {
        var obj = repairJSON(text);
        if (obj) return obj;
        var strict = messages.concat([{
          role: 'user',
          content: 'Sua resposta anterior NÃO era um JSON válido. Responda NOVAMENTE apenas com o objeto JSON pedido, com aspas retas ("), sem markdown, sem comentários e sem texto fora do JSON.'
        }]);
        return fetchResilient(strict, active, 0.4).then(function (t2) {
          var o2 = repairJSON(t2);
          if (o2) return o2;
          throw new Error('O modelo não devolveu um JSON válido. Tente gerar novamente.');
        });
      });
    });
  }

  // ================= prompt =================
  function buildMessages(opts) {
    var sys = 'Você é um redator especialista em documentos oficiais e certificados de conclusão em português do Brasil. ' +
      'Escreve textos formais, precisos e elegantes, no padrão de certificados de instituições de ensino. ' +
      'Nunca invente carga horária, datas ou nomes que não foram fornecidos. ' +
      'Responda SOMENTE com um objeto JSON válido (aspas retas), sem markdown nem texto fora do JSON.';

    var schema = {
      titulo: 'string — título do documento em maiúsculas, curto. Quase sempre "CERTIFICADO DE CONCLUSÃO" (ou "CERTIFICADO DE PARTICIPAÇÃO" se fizer mais sentido pelo contexto).',
      abertura: 'string curta — a frase de abertura antes do nome do aluno. Ex: "Certificamos que" ou "A "+emissor+" certifica que". Máx 8 palavras.',
      conclusao: 'string — a frase que vem DEPOIS do nome do aluno e ANTES do nome do curso. Ex: "concluiu com aproveitamento o curso" ou "participou e concluiu o programa". Deve terminar de forma que o nome do curso venha logo em seguida. Máx 12 palavras.',
      descricao: 'string — 1 ou 2 frases descrevendo o que foi desenvolvido/aprendido no curso, com base no tema informado. Tom formal. Máx 45 palavras.',
      competencias: 'array de 3 a 6 strings CURTAS (2-4 palavras cada) — competências/habilidades desenvolvidas no curso, com base no tema. Ex: "Prompts avançados", "Automação com IA". Sem pontuação final.'
    };

    var u = 'Gere o texto oficial de um certificado com estes dados.\n\n' +
      'NOME DO CURSO: ' + opts.curso + '\n' +
      'SOBRE O CURSO (tema/conteúdo): ' + opts.tema + '\n' +
      'EMISSOR: ' + (opts.emissor || '(não informado)') + '\n' +
      'CARGA HORÁRIA: ' + (opts.carga || '(não informada)') + '\n' +
      'TOM DESEJADO: ' + opts.tom + '\n\n' +
      'Regras: o texto será impresso num certificado, então seja conciso e formal. Não inclua o nome do aluno no JSON (ele é inserido pelo sistema). Não inclua datas.\n\n' +
      'Formato de saída (JSON, exatamente estas chaves):\n' + JSON.stringify(schema, null, 2);

    return [{ role: 'system', content: sys }, { role: 'user', content: u }];
  }

  // ================= normalize =================
  function normalizeData(raw, opts) {
    var d = raw || {};
    var out = {};
    out.titulo = (clean(d.titulo) || 'CERTIFICADO DE CONCLUSÃO').toUpperCase();
    out.abertura = clean(d.abertura) || 'Certificamos que';
    out.conclusao = clean(d.conclusao) || 'concluiu com aproveitamento o curso';
    out.descricao = clean(d.descricao);
    var comp = Array.isArray(d.competencias) ? d.competencias.map(clean).filter(Boolean) : [];
    out.competencias = comp.slice(0, 6);
    // carry the user inputs used at render time
    out.curso = opts.curso;
    out.emissor = opts.emissor;
    out.carga = opts.carga;
    out.dataISO = opts.dataISO;
    out.dataFmt = fmtDateBR(opts.dataISO);
    out.cidade = opts.cidade;
    out.assina = opts.assina;
    out.cargo = opts.cargo;
    out.cor = opts.cor;
    return out;
  }

  // ================= RENDER (deterministic certificate sheet) =================
  function buildSheet(data, alunoName) {
    var spot = normalizeHex(data.cor) || '#b08d3f';
    var year = (data.dataISO && /^(\d{4})/.exec(data.dataISO)) ? /^(\d{4})/.exec(data.dataISO)[1] : String(new Date().getFullYear());

    var logoHtml = currentLogo ? '<img class="cert-logo" src="' + esc(currentLogo) + '" alt="">' : '';
    var emitterHtml = data.emissor ? '<p class="cert-emitter">' + esc(data.emissor) + '</p>' : '';

    var descHtml = data.descricao ? '<p class="cert-desc">' + esc(data.descricao) + '</p>' : '';
    var skillsHtml = data.competencias.length ? '<div class="cert-skills">' +
      data.competencias.map(function (c) { return '<span class="cert-skill">' + esc(c) + '</span>'; }).join('') + '</div>' : '';

    // footer three columns: meta (left) · seal (center) · signature (right)
    var metaRows = [];
    if (data.carga) metaRows.push('<div class="cert-meta-row"><b>Carga horária</b>' + esc(data.carga) + '</div>');
    if (data.dataFmt) metaRows.push('<div class="cert-meta-row"><b>Data</b>' + esc(data.dataFmt) + '</div>');
    if (data.cidade) metaRows.push('<div class="cert-meta-row"><b>Local</b>' + esc(data.cidade) + '</div>');
    var metaHtml = '<div class="cert-meta">' + (metaRows.join('') || '&nbsp;') + '</div>';

    var sigHtml = '<div class="cert-sig">' +
      '<div class="cert-sig-line"></div>' +
      '<div class="cert-sig-name">' + esc(data.assina || 'Assinatura') + '</div>' +
      (data.cargo ? '<div class="cert-sig-role">' + esc(data.cargo) + '</div>' : '') +
      '</div>';

    var sealHtml = '<div class="cert-seal">' +
      '<div class="cert-medallion">' +
        '<span class="cm-top">MAESTRIA</span>' +
        '<span class="cm-star">&#9733;</span>' +
        '<span class="cm-bot">' + esc(year) + '</span>' +
      '</div>' +
      '<div class="cert-ribbon"></div>' +
    '</div>';

    var html =
      '<div class="cert-sheet" style="--spot:' + esc(spot) + '"><div class="cert-frame">' +
        '<span class="cert-corner tl"></span><span class="cert-corner tr"></span>' +
        '<span class="cert-corner bl"></span><span class="cert-corner br"></span>' +
        '<div class="cert-top">' +
          logoHtml + emitterHtml +
          '<h1 class="cert-title">' + esc(data.titulo) + '</h1>' +
          '<div class="cert-title-rule"></div>' +
        '</div>' +
        '<p class="cert-open">' + esc(data.abertura) + '</p>' +
        '<div class="cert-name-wrap"><span class="cert-name">' + esc(alunoName) + '</span></div>' +
        '<p class="cert-body">' + esc(data.conclusao) + ' <span class="cert-course">' + esc(data.curso) + '</span>.</p>' +
        descHtml +
        skillsHtml +
        '<div class="cert-footer">' + metaHtml + sealHtml + sigHtml + '</div>' +
        '<p class="cert-verify">Emitido via Certificado IA · Comunidade Maestros da IA</p>' +
      '</div></div>';
    return html;
  }

  // ================= preview + fit =================
  function renderPreview(data, alunoName) {
    var body = $('stage-body');
    body.innerHTML = buildSheet(data, alunoName);
    requestAnimationFrame(fitPreview);
  }
  var _fitTimer;
  function fitPreview() {
    var frame = document.querySelector('.stage-frame');
    var scaleBox = $('preview-scale');
    var sheet = scaleBox && scaleBox.querySelector('.cert-sheet');
    if (!frame || !scaleBox || !sheet) return;
    var avail = frame.clientWidth - 36;
    var natural = 1400;
    var scale = Math.min(1, avail / natural);
    scaleBox.style.transform = 'scale(' + scale + ')';
    scaleBox.style.height = (sheet.getBoundingClientRect().height) + 'px';
    frame.style.minHeight = (sheet.offsetHeight * scale + 36) + 'px';
  }
  window.addEventListener('resize', function () { clearTimeout(_fitTimer); _fitTimer = setTimeout(fitPreview, 150); });

  // ================= export (SVG foreignObject → canvas) =================
  // Renders arbitrary certificate HTML off-screen at W=1400 → canvas at `scale`.
  function htmlToCanvas(sheetHtml, scale) {
    return new Promise(function (resolve, reject) {
      try {
        var W = 1400;
        var holder = document.createElement('div');
        holder.style.cssText = 'position:fixed;left:-99999px;top:0;width:' + W + 'px;';
        holder.innerHTML = sheetHtml;
        document.body.appendChild(holder);
        var sheet = holder.querySelector('.cert-sheet');
        var h = Math.ceil(sheet.getBoundingClientRect().height) || 990;
        var xhtml = new XMLSerializer().serializeToString(sheet);
        document.body.removeChild(holder);

        var svg = '<svg xmlns="http://www.w3.org/2000/svg" width="' + W + '" height="' + h + '">' +
          '<foreignObject width="100%" height="100%">' +
          '<div xmlns="http://www.w3.org/1999/xhtml">' + xhtml + '</div>' +
          '</foreignObject></svg>';
        var svgUrl = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
        var img = new Image();
        img.onload = function () {
          var canvas = document.createElement('canvas');
          canvas.width = W * scale; canvas.height = h * scale;
          var ctx = canvas.getContext('2d');
          ctx.fillStyle = '#fbf9f3'; ctx.fillRect(0, 0, canvas.width, canvas.height);
          ctx.setTransform(scale, 0, 0, scale, 0, 0);
          ctx.drawImage(img, 0, 0);
          resolve(canvas);
        };
        img.onerror = function () { reject(new Error('img')); };
        img.src = svgUrl;
      } catch (e) { reject(e); }
    });
  }
  function currentSheetHtml() {
    var el = $('stage-body') && $('stage-body').querySelector('.cert-sheet');
    return el ? el.outerHTML : null;
  }
  function exportPNG() {
    var html = currentSheetHtml();
    if (!html) { toast('Gere um certificado primeiro.', true); return; }
    toast('Renderizando PNG...');
    htmlToCanvas(html, 2).then(function (canvas) {
      canvas.toBlob(function (blob) {
        if (!blob) { toast('Não foi possível exportar. Tente copiar o texto.', true); return; }
        var name = (mode === 'single' && currentOpts) ? currentOpts.aluno : (currentData && currentData.curso);
        triggerDownload(blob, 'certificado-' + slug(name) + '.png');
        toast('Certificado baixado em PNG.');
      }, 'image/png');
    }).catch(function () { toast('Não foi possível gerar a imagem. Tente copiar o texto.', true); });
  }
  function makeThumb(html) {
    return htmlToCanvas(html, 0.3).then(function (canvas) {
      try { return canvas.toDataURL('image/jpeg', 0.7); } catch (_) { return ''; }
    }).catch(function () { return ''; });
  }

  // ================= batch (list → PNG each → .zip) =================
  function setBatchUI(on) {
    var p = $('batch-panel'); if (p) p.style.display = on ? 'block' : 'none';
  }
  function batchProgress(done, total, label) {
    var fill = $('batch-fill'); if (fill) fill.style.width = (total ? Math.round(done / total * 100) : 0) + '%';
    var st = $('batch-status'); if (st) st.textContent = label || (done + ' de ' + total + ' certificados prontos');
  }
  // Render every student's cert to a PNG data URI (sequential to keep memory sane).
  function renderBatch(data, names) {
    batchResults = [];
    var total = names.length;
    setBatchUI(true); batchProgress(0, total, 'Preparando ' + total + ' certificados...');
    var i = 0;
    function next() {
      if (i >= total) { batchProgress(total, total, total + ' certificados prontos — baixe o .zip'); return Promise.resolve(); }
      var name = names[i];
      var html = buildSheet(data, name);
      return htmlToCanvas(html, 2).then(function (canvas) {
        return new Promise(function (resolve) {
          canvas.toBlob(function (blob) {
            var reader = new FileReader();
            reader.onload = function () { batchResults.push({ name: name, dataURI: String(reader.result) }); resolve(); };
            reader.onerror = function () { resolve(); };
            reader.readAsDataURL(blob || new Blob());
          }, 'image/png');
        });
      }).then(function () {
        i++; batchProgress(i, total);
        // preview the FIRST one on the stage
        if (i === 1) { renderPreview(data, names[0]); }
        return next();
      });
    }
    return next();
  }
  function downloadZip() {
    if (!batchResults.length) { toast('Gere os certificados da turma primeiro.', true); return; }
    var files = batchResults.map(function (r, idx) {
      return { name: 'certificado-' + String(idx + 1).padStart(2, '0') + '-' + slug(r.name) + '.png', bytes: dataURItoBytes(r.dataURI) };
    });
    try {
      var blob = buildZip(files);
      triggerDownload(blob, 'certificados-' + slug(currentData && currentData.curso) + '.zip');
      toast(files.length + ' certificados baixados em .zip.');
    } catch (e) {
      toast('Não foi possível montar o .zip. Baixe um a um.', true);
    }
  }

  // ---- minimal ZIP (STORE method, no library) — COR-037 ----
  var CRC_TABLE = (function () {
    var t = new Uint32Array(256);
    for (var n = 0; n < 256; n++) { var c = n; for (var k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1); t[n] = c >>> 0; }
    return t;
  })();
  function crc32(bytes) { var c = 0xFFFFFFFF; for (var i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xFF] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; }
  function strBytes(s) { var out = []; for (var i = 0; i < s.length; i++) out.push(s.charCodeAt(i) & 0xFF); return out; }
  function u16(n) { return [n & 0xFF, (n >>> 8) & 0xFF]; }
  function u32(n) { return [n & 0xFF, (n >>> 8) & 0xFF, (n >>> 16) & 0xFF, (n >>> 24) & 0xFF]; }
  function buildZip(files) {
    var chunks = [], central = [], offset = 0;
    files.forEach(function (f) {
      var nameBytes = strBytes(f.name), crc = crc32(f.bytes), size = f.bytes.length;
      var local = [].concat(u32(0x04034b50), u16(20), u16(0), u16(0), u16(0), u16(0), u32(crc), u32(size), u32(size), u16(nameBytes.length), u16(0), nameBytes);
      var localArr = new Uint8Array(local.length + size); localArr.set(local, 0); localArr.set(f.bytes, local.length);
      chunks.push(localArr);
      var cen = [].concat(u32(0x02014b50), u16(20), u16(20), u16(0), u16(0), u16(0), u16(0), u32(crc), u32(size), u32(size), u16(nameBytes.length), u16(0), u16(0), u16(0), u16(0), u32(0), u32(offset), nameBytes);
      central.push(new Uint8Array(cen)); offset += localArr.length;
    });
    var centralSize = central.reduce(function (a, c) { return a + c.length; }, 0);
    var eocd = new Uint8Array([].concat(u32(0x06054b50), u16(0), u16(0), u16(files.length), u16(files.length), u32(centralSize), u32(offset), u16(0)));
    return new Blob(chunks.concat(central).concat([eocd]), { type: 'application/zip' });
  }
  function dataURItoBytes(dataURI) {
    var comma = dataURI.indexOf(','), bin = atob(dataURI.slice(comma + 1)), len = bin.length, bytes = new Uint8Array(len);
    for (var i = 0; i < len; i++) bytes[i] = bin.charCodeAt(i);
    return bytes;
  }
  function triggerDownload(blobOrUrl, filename) {
    var url = (typeof blobOrUrl === 'string') ? blobOrUrl : URL.createObjectURL(blobOrUrl);
    var a = document.createElement('a'); a.href = url; a.download = filename;
    document.body.appendChild(a); a.click(); document.body.removeChild(a);
    if (typeof blobOrUrl !== 'string') setTimeout(function () { URL.revokeObjectURL(url); }, 1500);
  }

  // ================= copy text =================
  function dataToText(d, alunoName) {
    var L = [];
    L.push(d.titulo);
    L.push('');
    L.push(d.abertura + ' ' + (alunoName || '') );
    L.push(d.conclusao + ' ' + d.curso + '.');
    if (d.descricao) { L.push(''); L.push(d.descricao); }
    if (d.competencias.length) { L.push(''); L.push('Competências: ' + d.competencias.join(', ')); }
    L.push('');
    if (d.carga) L.push('Carga horária: ' + d.carga);
    if (d.dataFmt) L.push('Data: ' + d.dataFmt);
    if (d.cidade) L.push('Local: ' + d.cidade);
    if (d.emissor) L.push('Emissor: ' + d.emissor);
    if (d.assina) L.push('Assinatura: ' + d.assina + (d.cargo ? ' — ' + d.cargo : ''));
    return L.join('\n');
  }
  function copyText() {
    if (!currentData) { toast('Gere um certificado primeiro.', true); return; }
    var name = (mode === 'single' && currentOpts) ? currentOpts.aluno : (batchResults[0] && batchResults[0].name) || '';
    var txt = dataToText(currentData, name);
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(txt).then(function () { toast('Texto copiado.'); }, function () { fallbackCopy(txt); });
    } else { fallbackCopy(txt); }
  }
  function fallbackCopy(txt) {
    var ta = document.createElement('textarea'); ta.value = txt; ta.style.position = 'fixed'; ta.style.left = '-9999px';
    document.body.appendChild(ta); ta.select();
    try { document.execCommand('copy'); toast('Texto copiado.'); } catch (_) { toast('Não foi possível copiar.', true); }
    document.body.removeChild(ta);
  }

  // ================= library =================
  function loadLib() { try { return JSON.parse(localStorage.getItem(LIB_KEY)) || []; } catch (_) { return []; } }
  function saveLib(list) { try { localStorage.setItem(LIB_KEY, JSON.stringify(list)); } catch (_) {} }
  function saveCurrent() {
    if (!currentData) { toast('Gere um certificado primeiro.', true); return; }
    var html = currentSheetHtml();
    if (!html) { toast('Gere um certificado primeiro.', true); return; }
    toast('Salvando...');
    makeThumb(html).then(function (thumb) {
      var list = loadLib();
      var name = (mode === 'single' && currentOpts) ? currentOpts.aluno : (currentData.curso + ' (turma)');
      list.unshift({ id: 'cert_' + Date.now(), data: currentData, opts: currentOpts, logo: currentLogo, thumb: thumb, nome: name, aluno: (mode === 'single' && currentOpts) ? currentOpts.aluno : '' });
      if (list.length > 12) list = list.slice(0, 12);
      saveLib(list); renderLibrary(); toast('Certificado salvo.');
    });
  }
  function renderLibrary() {
    var grid = $('library-grid'); if (!grid) return;
    var list = loadLib();
    var count = $('lib-count');
    if (count) count.textContent = list.length ? (list.length + ' salvo' + (list.length > 1 ? 's' : '')) : '';
    if (!list.length) { grid.innerHTML = '<p class="lib-empty">Nenhum certificado salvo ainda. Gere um e clique em “Salvar”.</p>'; return; }
    grid.innerHTML = '';
    list.forEach(function (item, i) {
      var card = document.createElement('div'); card.className = 'lib-card';
      var num = ('00' + (list.length - i)).slice(-3);
      card.innerHTML =
        '<div class="lib-thumb">' + (item.thumb ? '<img alt="" src="' + item.thumb + '">' : '') + '</div>' +
        '<div class="lib-meta"><span class="lib-num">Nº' + num + '</span>' +
        '<span class="lib-title">' + esc(item.nome || 'Certificado') + '</span>' +
        '<button class="lib-del" data-id="' + item.id + '">Excluir</button></div>';
      card.querySelector('.lib-thumb').addEventListener('click', function () { reopen(item); });
      card.querySelector('.lib-title').addEventListener('click', function () { reopen(item); });
      card.querySelector('.lib-del').addEventListener('click', function (e) { e.stopPropagation(); delItem(item.id); });
      grid.appendChild(card);
    });
  }
  function reopen(item) {
    currentData = item.data; currentOpts = item.opts; currentLogo = item.logo || null; pendingLogo = currentLogo;
    setMode('single');
    applyOptsToControls(item.opts);
    renderPreview(currentData, item.aluno || (item.opts && item.opts.aluno) || '');
    $('stage-actions').style.display = 'flex';
    var zb = $('btn-zip'); if (zb) zb.style.display = 'none';
    $('run-stamp').textContent = 'Reaberto';
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }
  function delItem(id) {
    saveLib(loadLib().filter(function (x) { return x.id !== id; })); renderLibrary(); toast('Certificado removido.');
  }
  function applyOptsToControls(o) {
    if (!o) return;
    var map = { aluno: 'in-aluno', curso: 'in-curso', tema: 'in-tema', emissor: 'in-emissor', carga: 'in-carga', cidade: 'in-cidade', assina: 'in-assina', cargo: 'in-cargo' };
    Object.keys(map).forEach(function (k) { if ($(map[k]) && o[k] != null) $(map[k]).value = o[k]; });
    if (o.dataISO && $('in-data')) $('in-data').value = o.dataISO;
    setChip('chips-tom', o.tom);
    if (o.cor && $('in-cor')) { $('in-cor').value = o.cor; if ($('cor-hex')) $('cor-hex').textContent = o.cor.toUpperCase(); }
  }

  // ================= logo (local file → data URL, export-safe) =================
  function readLogoFile(file) {
    return new Promise(function (resolve) {
      if (!file || !/^image\//.test(file.type)) { resolve(null); return; }
      if (file.size > 4 * 1024 * 1024) { toast('Logo muito grande (máx. 4MB).', true); resolve(null); return; }
      var fr = new FileReader();
      fr.onload = function () { resolve(String(fr.result)); };
      fr.onerror = function () { resolve(null); };
      fr.readAsDataURL(file);
    });
  }

  // ================= mode =================
  function setMode(m) {
    mode = m;
    document.querySelectorAll('#mode-tabs .mode-tab').forEach(function (t) { t.classList.toggle('active', t.getAttribute('data-mode') === m); });
    document.querySelectorAll('.only-single').forEach(function (e) { e.style.display = (m === 'single') ? '' : 'none'; });
    document.querySelectorAll('.only-batch').forEach(function (e) { e.style.display = (m === 'batch') ? '' : 'none'; });
    var g = $('btn-generate'); if (g) g.textContent = (m === 'batch') ? 'Gerar certificados da turma' : 'Gerar certificado';
    // batch-only export button visibility follows a successful render, hide by default on switch
    var zb = $('btn-zip'); if (zb && m === 'single') zb.style.display = 'none';
  }

  // ================= generate =================
  function setBusy(b) {
    var g = $('btn-generate'); if (g) { g.disabled = b; g.textContent = b ? 'Gerando...' : (mode === 'batch' ? 'Gerar certificados da turma' : 'Gerar certificado'); }
    var r = $('btn-regenerate'); if (r) r.disabled = b;
  }
  function collectOpts() {
    return {
      aluno: clean($('in-aluno') ? $('in-aluno').value : ''),
      alunosRaw: $('in-alunos') ? $('in-alunos').value : '',
      curso: clean($('in-curso') ? $('in-curso').value : ''),
      tema: clean($('in-tema') ? $('in-tema').value : ''),
      emissor: clean($('in-emissor') ? $('in-emissor').value : ''),
      carga: clean($('in-carga') ? $('in-carga').value : ''),
      dataISO: clean($('in-data') ? $('in-data').value : ''),
      cidade: clean($('in-cidade') ? $('in-cidade').value : ''),
      assina: clean($('in-assina') ? $('in-assina').value : ''),
      cargo: clean($('in-cargo') ? $('in-cargo').value : ''),
      tom: chipVal('chips-tom') || 'Formal e institucional',
      cor: normalizeHex($('in-cor') ? $('in-cor').value : '') || '#b08d3f'
    };
  }
  function generate() {
    var opts = collectOpts();
    var names;
    if (mode === 'batch') {
      names = (opts.alunosRaw || '').split(/\n+/).map(function (x) { return clean(x); }).filter(Boolean);
      if (!names.length) { toast('Cole a lista de alunos (um por linha).', true); if ($('in-alunos')) $('in-alunos').focus(); return; }
      if (names.length > 60) { toast('Máximo de 60 alunos por lote. Divida em turmas menores.', true); return; }
    } else {
      if (!opts.aluno) { toast('Informe o nome do aluno.', true); if ($('in-aluno')) $('in-aluno').focus(); return; }
      names = [opts.aluno];
    }
    if (!opts.curso) { toast('Informe o nome do curso.', true); if ($('in-curso')) $('in-curso').focus(); return; }
    if (!opts.tema || opts.tema.length < 8) { toast('Descreva sobre o que foi o curso.', true); if ($('in-tema')) $('in-tema').focus(); return; }
    var active = activeKey();
    if (!active) { toast('Configure sua chave de IA primeiro.', true); if (window.MembershipGate) MembershipGate.showScreen('key-screen'); return; }

    setBusy(true);
    setBatchUI(false);
    $('stage-body').innerHTML =
      '<div class="stage-loading"><div class="seal-anim"></div>' +
      '<p>Redigindo o texto oficial...</p></div>';
    $('stage-actions').style.display = 'none';
    $('run-stamp').textContent = 'Gerando...';

    currentLogo = pendingLogo;
    generateJSON(buildMessages(opts), active).then(function (raw) {
      var data = normalizeData(raw, opts);
      currentData = data; currentOpts = opts;
      var zb = $('btn-zip');
      if (mode === 'batch') {
        $('run-stamp').textContent = 'Emitindo ' + names.length + '...';
        return renderBatch(data, names).then(function () {
          $('stage-actions').style.display = 'flex';
          if (zb) zb.style.display = '';
          $('run-stamp').textContent = names.length + ' prontos';
          toast(names.length + ' certificados gerados!');
        });
      } else {
        if (zb) zb.style.display = 'none';
        renderPreview(data, opts.aluno);
        $('stage-actions').style.display = 'flex';
        $('run-stamp').textContent = 'Pronto';
        toast('Certificado gerado!');
      }
    }).catch(function (err) {
      $('stage-body').innerHTML = '<div class="stage-empty"><h3>Não deu certo</h3><p>' + esc(err && err.message ? err.message : 'Erro ao gerar. Tente novamente.') + '</p></div>';
      $('run-stamp').textContent = 'Aguardando';
      setBatchUI(false);
      toast(err && err.message ? err.message : 'Erro ao gerar.', true);
    }).then(function () { setBusy(false); });
  }

  // ================= wire (idempotent) =================
  function wire() {
    if (wired) return;
    if (!$('app-screen') || !$('app-screen').classList.contains('active')) return;
    wired = true;

    wireChips('chips-tom');
    // default date = today
    if ($('in-data') && !$('in-data').value) {
      try { $('in-data').value = new Date().toISOString().slice(0, 10); } catch (_) {}
    }

    document.querySelectorAll('#mode-tabs .mode-tab').forEach(function (t) {
      t.addEventListener('click', function () { setMode(t.getAttribute('data-mode')); });
      t.addEventListener('keydown', function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setMode(t.getAttribute('data-mode')); } });
    });

    var cor = $('in-cor');
    if (cor) cor.addEventListener('input', function () { if ($('cor-hex')) $('cor-hex').textContent = normalizeHex(cor.value).toUpperCase(); });
    var presets = $('cor-presets');
    if (presets) presets.querySelectorAll('i').forEach(function (i) {
      i.addEventListener('click', function () {
        var c = i.getAttribute('data-c'); if (cor) cor.value = c; if ($('cor-hex')) $('cor-hex').textContent = c.toUpperCase();
      });
    });

    var logo = $('in-logo');
    if (logo) logo.addEventListener('change', function () {
      var file = logo.files && logo.files[0];
      readLogoFile(file).then(function (dataUrl) {
        pendingLogo = dataUrl;
        if (file && !dataUrl) { toast('Não consegui usar essa logo.', true); return; }
        if (dataUrl) toast('Logo adicionada.');
        currentLogo = pendingLogo;
        if (currentData && mode === 'single' && currentOpts) renderPreview(currentData, currentOpts.aluno);
      });
    });

    if (window.ApiKeyManager && ApiKeyManager.renderModelPicker) ApiKeyManager.renderModelPicker('model-select');

    var g = $('btn-generate'); if (g) g.addEventListener('click', generate);
    var rg = $('btn-regenerate'); if (rg) rg.addEventListener('click', generate);
    var ex = $('btn-export'); if (ex) ex.addEventListener('click', exportPNG);
    var zp = $('btn-zip'); if (zp) zp.addEventListener('click', downloadZip);
    var cp = $('btn-copy'); if (cp) cp.addEventListener('click', copyText);
    var sv = $('btn-save'); if (sv) sv.addEventListener('click', saveCurrent);

    setMode('single');
    renderLibrary();
  }

  // 3 idempotent init triggers (COR-008 + COR-044)
  function go() { wire(); }
  document.addEventListener('maestria:app-ready', go);
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', function () { setTimeout(go, 60); });
  } else { setTimeout(go, 60); }
  (function () {
    var app = document.getElementById('app-screen');
    if (!app || !window.MutationObserver) return;
    var mo = new MutationObserver(function () { if (app.classList.contains('active')) go(); });
    mo.observe(app, { attributes: true, attributeFilter: ['class'] });
  })();

})();
