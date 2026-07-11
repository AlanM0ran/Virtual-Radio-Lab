/* ==========================================================================
   app.js — Orquestación de la interfaz del Sintonizador RLC·AM
   Depende de dsp.js (debe cargarse antes en el HTML).
   ========================================================================== */

// ---------------------------------------------------------------------
// Constantes
// ---------------------------------------------------------------------
const FS = 44100;                  // frecuencia de muestreo de trabajo (Hz)
const MAX_DURACION_SEG = 30;        // tope por audio: mantiene el procesamiento
                                     // (FFT + filtrado) ágil en el navegador
const NUM_CANALES = 3;
const FREQS_DEFECTO_KHZ = [5, 9, 13];
const VENTANA_ENVOLVENTE = 8;       // muestras, suavizado fijo previo al filtro ajustable

const ASPECTO_DIAL = 900 / 220;
const ASPECTO_OSC = 1200 / 360;
const ASPECTO_ESPECTRO = 1200 / 360;

// Colores (deben coincidir con las variables definidas en style.css)
const COLOR_ESTACION = ['#29d3ff', '#ff6bd6', '#ffe066'];
const COLOR_MOD = '#29d3ff';
const COLOR_FILT = '#ffa93d';
const COLOR_DEMOD = '#7cff6b';
const COLOR_ACCENT = '#ffa93d';
const COLOR_WARN = '#ff5d5d';

// ---------------------------------------------------------------------
// Estado
// ---------------------------------------------------------------------
const estado = {
  canales: [null, null, null],              // { audio: Float64Array, nombre } | null
  frecuenciasCanal: FREQS_DEFECTO_KHZ.slice(), // kHz
  frecuenciaRecepcion: 5,                    // kHz
  L_mH: 10,
  R_ohm: 200,
  C_nF: 100,
  modoAvanzado: false,
  indiceModulacion: 0.8,
  anchoBandaAudio_kHz: 3,
  cortePostDemod_kHz: 2,
  ventanaTiempoMs: 10,
  resultado: null,                           // se completa al procesar
};

let audioCtxCompartido = null;

// ---------------------------------------------------------------------
// Utilidades
// ---------------------------------------------------------------------
function $(id) { return document.getElementById(id); }

function debounce(fn, ms) {
  let t;
  return (...args) => { clearTimeout(t); t = setTimeout(() => fn(...args), ms); };
}

function esperarFrame() {
  return new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
}

function prepararCanvasHiDPI(canvas, opciones) {
  const dpr = window.devicePixelRatio || 1;
  const rect = canvas.getBoundingClientRect();
  const cssWidth = rect.width || canvas.parentElement.clientWidth || 300;
  let cssHeight;
  if (opciones && opciones.alturaFija) {
    cssHeight = opciones.alturaFija;
  } else {
    const aspecto = (opciones && opciones.aspecto) || (canvas.width / canvas.height);
    cssHeight = cssWidth / aspecto;
  }
  canvas.style.height = cssHeight + 'px';
  canvas.width = Math.max(1, Math.round(cssWidth * dpr));
  canvas.height = Math.max(1, Math.round(cssHeight * dpr));
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return { ctx, width: cssWidth, height: cssHeight };
}

function obtenerAudioContext() {
  if (!audioCtxCompartido) {
    audioCtxCompartido = new (window.AudioContext || window.webkitAudioContext)();
  }
  return audioCtxCompartido;
}

// ---------------------------------------------------------------------
// Carga y preparación de audio (WAV/MP3 vía Web Audio API — decodeAudioData
// resuelve ambos formatos de forma nativa, sin depender de librerías externas)
// ---------------------------------------------------------------------
async function decodificarArchivo(file) {
  const buf = await file.arrayBuffer();
  const ctx = obtenerAudioContext();
  const audioBuffer = await ctx.decodeAudioData(buf);
  let data;
  if (audioBuffer.numberOfChannels > 1) {
    const ch0 = audioBuffer.getChannelData(0);
    const ch1 = audioBuffer.getChannelData(1);
    data = new Float64Array(ch0.length);
    for (let i = 0; i < data.length; i++) data[i] = (ch0[i] + ch1[i]) / 2;
  } else {
    data = Float64Array.from(audioBuffer.getChannelData(0));
  }
  return { data, fsOriginal: audioBuffer.sampleRate };
}

function prepararAudio(data, fsOriginal, fsDestino) {
  let recortado = data;
  const duracion = data.length / fsOriginal;
  let advertencia = null;
  if (duracion > MAX_DURACION_SEG) {
    const nMax = Math.floor(MAX_DURACION_SEG * fsOriginal);
    recortado = data.slice(0, nMax);
    advertencia = 'Audio recortado a ' + MAX_DURACION_SEG + 's (duraba ' + duracion.toFixed(1) + 's) para mantener el procesamiento ágil en el navegador.';
  }
  const remuestreado = DSP.remuestrear(recortado, fsOriginal, fsDestino);
  const normalizado = DSP.normalizar(remuestreado);
  return { audio: normalizado, advertencia: advertencia };
}

// ---------------------------------------------------------------------
// Slots de canal (generados dinámicamente, 3 unidades)
// ---------------------------------------------------------------------
function crearSlotsDeCanal() {
  const cont = $('channels-grid');
  for (let i = 0; i < NUM_CANALES; i++) {
    const slot = document.createElement('div');
    slot.className = 'channel-slot';
    slot.innerHTML =
      '<div class="channel-slot-head">' +
        '<span class="channel-led" id="led-canal-' + i + '"></span>' +
        '<span class="channel-title">Canal ' + (i + 1) + '</span>' +
        '<span class="channel-name" id="nombre-canal-' + i + '">sin archivo</span>' +
      '</div>' +
      '<div class="channel-body">' +
        '<label class="file-input-label">📂 Elegir audio (WAV o MP3)' +
          '<input type="file" accept=".wav,.mp3,audio/*" id="input-canal-' + i + '">' +
        '</label>' +
        '<canvas class="mini-wave" id="wave-canal-' + i + '" width="600" height="34"></canvas>' +
        '<div class="channel-freq-row">' +
          '<label for="freq-canal-' + i + '">Frecuencia de emisión</label>' +
          '<input type="number" id="freq-canal-' + i + '" min="2" max="16" step="0.1" value="' + FREQS_DEFECTO_KHZ[i] + '">' +
          '<span class="unit">kHz</span>' +
        '</div>' +
        '<audio id="audio-canal-' + i + '" controls></audio>' +
      '</div>';
    cont.appendChild(slot);

    $('led-canal-' + i).style.color = COLOR_ESTACION[i];
    $('input-canal-' + i).addEventListener('change', (e) => cargarCanal(i, e));
    $('freq-canal-' + i).addEventListener('input', (e) => {
      const v = parseFloat(e.target.value);
      if (!isNaN(v)) estado.frecuenciasCanal[i] = v;
      dibujarDial();
      actualizarDiagnosticoDial();
    });
  }
}

async function cargarCanal(i, evento) {
  const file = evento.target.files[0];
  if (!file) return;
  $('nombre-canal-' + i).textContent = 'cargando…';
  try {
    const decodificado = await decodificarArchivo(file);
    const preparado = prepararAudio(decodificado.data, decodificado.fsOriginal, FS);
    estado.canales[i] = { audio: preparado.audio, nombre: file.name };

    $('nombre-canal-' + i).textContent = file.name;
    $('led-canal-' + i).classList.add('is-on');

    dibujarMiniWaveform($('wave-canal-' + i), preparado.audio);
    $('audio-canal-' + i).src = URL.createObjectURL(DSP.codificarWav(preparado.audio, FS));

    $('msg-estado').textContent = preparado.advertencia ||
      ('Canal ' + (i + 1) + ': "' + file.name + '" cargado (' + (preparado.audio.length / FS).toFixed(1) + 's).');

    dibujarDial();
    actualizarDiagnosticoDial();
  } catch (err) {
    console.error(err);
    $('nombre-canal-' + i).textContent = 'error al decodificar';
    $('msg-estado').textContent = 'No se pudo decodificar "' + file.name + '". ¿Es un WAV/MP3 válido?';
  }
}

function dibujarMiniWaveform(canvas, audio) {
  const prep = prepararCanvasHiDPI(canvas, { alturaFija: 34 });
  const ctx = prep.ctx, width = prep.width, height = prep.height;
  ctx.clearRect(0, 0, width, height);
  const N = audio.length;
  const pasos = Math.min(Math.round(width), 400);
  const muestrasPorPaso = Math.max(1, Math.floor(N / pasos));
  const midY = height / 2;
  ctx.strokeStyle = 'rgba(232,236,241,0.6)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (let px = 0; px < pasos; px++) {
    let mn = 1, mx = -1;
    const ini = px * muestrasPorPaso, fin = Math.min(N, ini + muestrasPorPaso);
    for (let i = ini; i < fin; i++) { if (audio[i] < mn) mn = audio[i]; if (audio[i] > mx) mx = audio[i]; }
    const x = (px / pasos) * width;
    ctx.moveTo(x, midY - mx * midY * 0.9);
    ctx.lineTo(x, midY - mn * midY * 0.9);
  }
  ctx.stroke();
}

// ---------------------------------------------------------------------
// RLC: valores derivados (f. resonancia, Q, ancho de banda) + circuito
// ---------------------------------------------------------------------
function actualizarDerivadosRLC() {
  const L = estado.L_mH * 1e-3;
  const R = estado.R_ohm;
  let C, fRes;

  if (estado.modoAvanzado) {
    C = estado.C_nF * 1e-9;
    fRes = DSP.calcularFResonancia(L, C);
  } else {
    fRes = estado.frecuenciaRecepcion * 1000;
    C = DSP.calcularC(fRes, L);
    estado.C_nF = C * 1e9;
    $('input-C').value = estado.C_nF.toFixed(1);
    $('slider-C').value = Math.min(8000, estado.C_nF).toFixed(1);
  }

  const Q = DSP.calcularQ(fRes, L, R);
  const bw = fRes / Q;

  $('disp-fres').textContent = (fRes / 1000).toFixed(2) + ' kHz';
  $('disp-Q').textContent = Q.toFixed(2);
  $('disp-bw').textContent = (bw / 1000).toFixed(2) + ' kHz';

  actualizarCircuito(R, estado.L_mH, estado.C_nF, fRes, Q);
  return { L: L, C: C, R: R, fRes: fRes, Q: Q, bw: bw };
}

const SVG_CIRCUITO =
  '<svg viewBox="0 0 600 190" xmlns="http://www.w3.org/2000/svg">' +
    '<line x1="40" y1="60" x2="40" y2="25" class="circuit-line"/>' +
    '<path d="M 30 25 L 40 8 L 50 25 Z" class="circuit-line"/>' +
    '<text x="8" y="20" class="circuit-label">antena</text>' +

    '<line x1="40" y1="60" x2="85" y2="60" class="circuit-line"/>' +
    '<polyline points="85,60 93,45 105,75 117,45 129,75 141,45 153,60" class="circuit-line"/>' +
    '<text x="107" y="34" class="circuit-label" text-anchor="middle">R</text>' +
    '<text id="val-R" x="119" y="100" class="circuit-value" text-anchor="middle">200 Ω</text>' +

    '<line x1="153" y1="60" x2="185" y2="60" class="circuit-line"/>' +
    '<path d="M 185 60 a 10 16 0 0 1 20 0 a 10 16 0 0 1 20 0 a 10 16 0 0 1 20 0 a 10 16 0 0 1 20 0" class="circuit-line"/>' +
    '<text x="225" y="34" class="circuit-label" text-anchor="middle">L</text>' +
    '<text id="val-L" x="225" y="100" class="circuit-value" text-anchor="middle">10.0 mH</text>' +

    '<line x1="265" y1="60" x2="300" y2="60" class="circuit-line"/>' +
    '<line x1="300" y1="42" x2="300" y2="78" class="circuit-line" stroke-width="3"/>' +
    '<line x1="314" y1="42" x2="314" y2="78" class="circuit-line" stroke-width="3"/>' +
    '<text x="307" y="34" class="circuit-label" text-anchor="middle">C</text>' +
    '<text id="val-C" x="307" y="100" class="circuit-value" text-anchor="middle">101.3 nF</text>' +

    '<line x1="314" y1="60" x2="560" y2="60" class="circuit-line"/>' +
    '<line x1="560" y1="60" x2="560" y2="145" class="circuit-line"/>' +
    '<line x1="560" y1="145" x2="90" y2="145" class="circuit-line"/>' +
    '<line x1="90" y1="145" x2="40" y2="145" class="circuit-line"/>' +
    '<line x1="40" y1="145" x2="40" y2="60" class="circuit-line"/>' +

    '<line x1="90" y1="145" x2="90" y2="160" class="circuit-line"/>' +
    '<line x1="78" y1="160" x2="102" y2="160" class="circuit-line"/>' +
    '<line x1="82" y1="166" x2="98" y2="166" class="circuit-line"/>' +
    '<line x1="86" y1="172" x2="94" y2="172" class="circuit-line"/>' +
    '<text x="112" y="164" class="circuit-label">tierra</text>' +

    '<text x="420" y="125" class="circuit-label">f₀ = <tspan id="val-fres" class="circuit-value">— kHz</tspan></text>' +
    '<text x="420" y="145" class="circuit-label">Q = <tspan id="val-Q-circuito" class="circuit-value">—</tspan></text>' +
  '</svg>';

function actualizarCircuito(R, L_mH, C_nF, fRes, Q) {
  const elR = $('val-R'), elL = $('val-L'), elC = $('val-C'), elFres = $('val-fres'), elQ = $('val-Q-circuito');
  if (elR) elR.textContent = R.toFixed(0) + ' Ω';
  if (elL) elL.textContent = L_mH.toFixed(1) + ' mH';
  if (elC) elC.textContent = C_nF.toFixed(1) + ' nF';
  if (elFres) elFres.textContent = (fRes / 1000).toFixed(2) + ' kHz';
  if (elQ) elQ.textContent = Q.toFixed(2);
}

// ---------------------------------------------------------------------
// Dial analógico de sintonía
// ---------------------------------------------------------------------
function dibujarDial() {
  const canvas = $('canvas-dial');
  const prep = prepararCanvasHiDPI(canvas, { aspecto: ASPECTO_DIAL });
  const ctx = prep.ctx, width = prep.width, height = prep.height;
  ctx.clearRect(0, 0, width, height);

  const margenX = 42;
  const anchoUtil = width - margenX * 2;
  const fMin = 2, fMax = 16;
  const yEscala = height * 0.58;
  const xDeFreq = (fKhz) => margenX + ((fKhz - fMin) / (fMax - fMin)) * anchoUtil;

  ctx.strokeStyle = 'rgba(136,146,163,0.5)';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(margenX, yEscala);
  ctx.lineTo(width - margenX, yEscala);
  ctx.stroke();

  ctx.font = '11px "IBM Plex Mono", monospace';
  ctx.fillStyle = 'rgba(136,146,163,0.85)';
  ctx.textAlign = 'center';
  for (let f = fMin; f <= fMax; f += 1) {
    const x = xDeFreq(f);
    const esGrande = (f % 2 === 0);
    ctx.beginPath();
    ctx.moveTo(x, yEscala - (esGrande ? 10 : 5));
    ctx.lineTo(x, yEscala + (esGrande ? 10 : 5));
    ctx.stroke();
    if (esGrande) ctx.fillText(String(f), x, yEscala + 26);
  }

  estado.canales.forEach((canal, i) => {
    if (!canal) return;
    const f = estado.frecuenciasCanal[i];
    const x = xDeFreq(f);
    ctx.fillStyle = COLOR_ESTACION[i];
    ctx.beginPath();
    ctx.moveTo(x, yEscala - 18);
    ctx.lineTo(x - 6, yEscala - 8);
    ctx.lineTo(x + 6, yEscala - 8);
    ctx.closePath();
    ctx.fill();
    ctx.font = '10.5px "IBM Plex Mono", monospace';
    ctx.fillText('C' + (i + 1), x, yEscala - 24);
  });

  const fRec = estado.frecuenciaRecepcion;
  const xAguja = xDeFreq(Math.max(fMin, Math.min(fMax, fRec)));

  const L = estado.L_mH * 1e-3;
  const fResActual = estado.modoAvanzado ? DSP.calcularFResonancia(L, estado.C_nF * 1e-9) : fRec * 1000;
  const Q = DSP.calcularQ(fResActual, L, estado.R_ohm);
  const bwKhz = (fResActual / Q) / 1000;

  let enganchada = false;
  estado.canales.forEach((canal, i) => {
    if (canal && Math.abs(estado.frecuenciasCanal[i] - fRec) <= bwKhz / 2) enganchada = true;
  });

  const colorAguja = enganchada ? COLOR_DEMOD : COLOR_ACCENT;
  ctx.strokeStyle = colorAguja;
  ctx.lineWidth = 2.5;
  ctx.shadowColor = colorAguja;
  ctx.shadowBlur = enganchada ? 10 : 3;
  ctx.beginPath();
  ctx.moveTo(xAguja, yEscala - 34);
  ctx.lineTo(xAguja, yEscala + 34);
  ctx.stroke();
  ctx.shadowBlur = 0;

  ctx.fillStyle = colorAguja;
  ctx.font = '600 15px "IBM Plex Mono", monospace';
  ctx.fillText(fRec.toFixed(1) + ' kHz', xAguja, yEscala + 52);
}

function actualizarDiagnosticoDial() {
  const el = $('dial-diagnostico');
  const cargados = [];
  estado.canales.forEach((c, i) => { if (c) cargados.push(i); });

  if (cargados.length === 0) {
    el.textContent = 'Cargá al menos un canal para ver el diagnóstico de sintonía.';
    return;
  }

  const fRec = estado.frecuenciaRecepcion * 1000;
  const L = estado.L_mH * 1e-3;
  const R = estado.R_ohm;
  const fResActual = estado.modoAvanzado ? DSP.calcularFResonancia(L, estado.C_nF * 1e-9) : fRec;
  const C = estado.modoAvanzado ? estado.C_nF * 1e-9 : DSP.calcularC(fResActual, L);

  let masCercano = cargados[0], distMin = Infinity;
  cargados.forEach((i) => {
    const d = Math.abs(estado.frecuenciasCanal[i] * 1000 - fRec);
    if (d < distMin) { distMin = d; masCercano = i; }
  });

  const Hres = DSP.respuestaRLC(fResActual, R, L, C);
  const magRes = Math.hypot(Hres.re, Hres.im);
  const Hest = DSP.respuestaRLC(estado.frecuenciasCanal[masCercano] * 1000, R, L, C);
  const magEst = Math.hypot(Hest.re, Hest.im);
  const atenuacionDb = 20 * Math.log10((magEst + 1e-12) / (magRes + 1e-12));
  const distKhz = distMin / 1000;

  if (distKhz < 0.05) {
    el.innerHTML = '<span class="ok">Sintonizado en la Canal ' + (masCercano + 1) + '</span> — atenuación ' + atenuacionDb.toFixed(1) + ' dB respecto del pico de resonancia';
  } else {
    el.innerHTML = 'Canal ' + (masCercano + 1) + ' más cercano, a ' + distKhz.toFixed(2) + ' kHz de distancia — <span class="warn">atenuación ' + atenuacionDb.toFixed(1) + ' dB</span>';
  }
}

// ---------------------------------------------------------------------
// Osciloscopio
// ---------------------------------------------------------------------
function dibujarOsciloscopio() {
  const canvas = $('canvas-osciloscopio');
  const prep = prepararCanvasHiDPI(canvas, { aspecto: ASPECTO_OSC });
  const ctx = prep.ctx, width = prep.width, height = prep.height;
  ctx.clearRect(0, 0, width, height);
  if (!estado.resultado) return;

  const r = estado.resultado;
  const ventanaMs = estado.ventanaTiempoMs;
  const muestras = Math.min(r.mezcla.length, Math.round(r.fs * ventanaMs / 1000));

  const series = [
    { datos: r.mezcla, color: COLOR_MOD, etiqueta: 'AM total (mezcla)' },
    { datos: r.filtrada, color: COLOR_FILT, etiqueta: 'Filtrada (RLC)' },
    { datos: r.demodulada, color: COLOR_DEMOD, etiqueta: 'Demodulada' },
  ];

  const filaAlto = height / 3;
  series.forEach((serie, idx) => {
    const yBase = idx * filaAlto;
    const yMid = yBase + filaAlto / 2;

    let maxAbs = 1e-9;
    for (let i = 0; i < muestras; i++) { const a = Math.abs(serie.datos[i]); if (a > maxAbs) maxAbs = a; }
    const escala = (filaAlto * 0.42) / maxAbs;

    ctx.strokeStyle = 'rgba(136,146,163,0.25)';
    ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(0, yMid); ctx.lineTo(width, yMid); ctx.stroke();

    ctx.strokeStyle = serie.color;
    ctx.lineWidth = 1.3;
    ctx.beginPath();
    for (let i = 0; i < muestras; i++) {
      const x = (i / muestras) * width;
      const y = yMid - serie.datos[i] * escala;
      if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.stroke();

    ctx.fillStyle = serie.color;
    ctx.textAlign = 'left';
    ctx.font = '11px "IBM Plex Mono", monospace';
    ctx.fillText(serie.etiqueta, 8, yBase + 14);
  });

  ctx.strokeStyle = 'rgba(42,49,64,0.9)';
  ctx.beginPath();
  ctx.moveTo(0, filaAlto); ctx.lineTo(width, filaAlto);
  ctx.moveTo(0, filaAlto * 2); ctx.lineTo(width, filaAlto * 2);
  ctx.stroke();
}

// ---------------------------------------------------------------------
// Analizador de espectro
// ---------------------------------------------------------------------
function dibujarEspectro() {
  const canvas = $('canvas-espectro');
  const prep = prepararCanvasHiDPI(canvas, { aspecto: ASPECTO_ESPECTRO });
  const ctx = prep.ctx, width = prep.width, height = prep.height;
  ctx.clearRect(0, 0, width, height);
  if (!estado.resultado) return;

  const r = estado.resultado;
  const N = DSP.nextPow2(r.mezcla.length);
  const re = new Float64Array(N), im = new Float64Array(N);
  re.set(r.mezcla);
  DSP.fft(re, im, false);

  const fMaxGraf = 20000;
  const binMax = Math.floor(fMaxGraf / r.fs * N);

  let magMax = 1e-9;
  const mags = new Float64Array(binMax);
  for (let k = 0; k < binMax; k++) { mags[k] = Math.hypot(re[k], im[k]); if (mags[k] > magMax) magMax = mags[k]; }

  const margenIzq = 46, margenInf = 22, margenSup = 24;
  const altoUtil = height - margenInf - margenSup;

  const xDeFreq = (fHz) => margenIzq + (fHz / fMaxGraf) * (width - margenIzq);
  const yDeDb = (db) => {
    const c = Math.max(-60, Math.min(0, db));
    return margenSup + altoUtil * (0 - c) / 60;
  };

  ctx.strokeStyle = 'rgba(42,49,64,0.7)';
  ctx.fillStyle = 'rgba(136,146,163,0.7)';
  ctx.font = '10px "IBM Plex Mono", monospace';
  ctx.textAlign = 'left';
  ctx.lineWidth = 1;
  for (let db = 0; db >= -60; db -= 20) {
    const y = yDeDb(db);
    ctx.beginPath(); ctx.moveTo(margenIzq, y); ctx.lineTo(width, y); ctx.stroke();
    ctx.fillText(db + ' dB', 4, y + 3);
  }
  for (let f = 0; f <= fMaxGraf; f += 2000) {
    const x = xDeFreq(f);
    ctx.beginPath(); ctx.moveTo(x, margenSup); ctx.lineTo(x, height - margenInf); ctx.stroke();
    ctx.fillText((f / 1000) + 'k', x - 8, height - 6);
  }

  ctx.strokeStyle = COLOR_MOD;
  ctx.lineWidth = 1.2;
  ctx.beginPath();
  for (let k = 0; k < binMax; k++) {
    const freq = k * r.fs / N;
    const x = xDeFreq(freq);
    const db = 20 * Math.log10((mags[k] + 1e-9) / (magMax + 1e-9));
    const y = yDeDb(db);
    if (k === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
  }
  ctx.stroke();

  let hMax = 1e-12;
  const hMags = new Float64Array(binMax);
  for (let k = 0; k < binMax; k++) {
    const freq = k * r.fs / N;
    const H = DSP.respuestaRLC(freq, r.R, r.L, r.C);
    hMags[k] = Math.hypot(H.re, H.im);
    if (hMags[k] > hMax) hMax = hMags[k];
  }
  ctx.strokeStyle = COLOR_FILT;
  ctx.lineWidth = 1.6;
  ctx.beginPath();
  for (let k = 0; k < binMax; k++) {
    const freq = k * r.fs / N;
    const x = xDeFreq(freq);
    const db = 20 * Math.log10((hMags[k] + 1e-15) / (hMax + 1e-15));
    const y = yDeDb(db);
    if (k === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
  }
  ctx.stroke();

  estado.canales.forEach((canal, i) => {
    if (!canal) return;
    const x = xDeFreq(estado.frecuenciasCanal[i] * 1000);
    ctx.strokeStyle = COLOR_ESTACION[i];
    ctx.setLineDash([3, 3]);
    ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(x, margenSup); ctx.lineTo(x, height - margenInf); ctx.stroke();
    ctx.setLineDash([]);
  });

  const xRec = xDeFreq(estado.frecuenciaRecepcion * 1000);
  ctx.strokeStyle = COLOR_ACCENT;
  ctx.lineWidth = 2;
  ctx.beginPath(); ctx.moveTo(xRec, margenSup); ctx.lineTo(xRec, height - margenInf); ctx.stroke();

  ctx.font = '11px "IBM Plex Mono", monospace';
  ctx.textAlign = 'left';
  ctx.fillStyle = COLOR_MOD; ctx.fillText('— espectro de la mezcla', margenIzq + 10, 16);
  ctx.fillStyle = COLOR_FILT; ctx.fillText('— |H(f)| del filtro RLC', margenIzq + 200, 16);
}

// ---------------------------------------------------------------------
// Pipeline de procesamiento
// ---------------------------------------------------------------------
function mostrarCargando(activo) {
  $('btn-spinner').hidden = !activo;
  $('btn-procesar').disabled = activo;
}

async function procesarYDemodular() {
  const cargados = estado.canales.filter((c) => c !== null);
  if (cargados.length === 0) {
    $('msg-estado').textContent = 'Cargá al menos un archivo de audio antes de sintonizar.';
    return;
  }

  mostrarCargando(true);
  $('msg-estado').textContent = 'Procesando…';
  await esperarFrame();

  try {
    const fs = FS;
    const duracionMax = Math.max.apply(null, cargados.map((c) => c.audio.length)) / fs;
    const N = Math.round(duracionMax * fs);

    const derivados = actualizarDerivadosRLC();
    const anchoBandaAudioHz = estado.anchoBandaAudio_kHz * 1000;
    const m = estado.indiceModulacion;

    const mezcla = new Float64Array(N);
    for (let i = 0; i < NUM_CANALES; i++) {
      const canal = estado.canales[i];
      if (!canal) continue;
      const limitado = DSP.pasabajosUnPolo(canal.audio, fs, anchoBandaAudioHz);
      const fc = estado.frecuenciasCanal[i] * 1000;
      const modulada = DSP.modularAM(limitado, fc, m, N, fs);
      for (let n = 0; n < N; n++) mezcla[n] += modulada[n];
    }

    const filtrada = DSP.aplicarFiltroRLC(mezcla, fs, derivados.R, derivados.L, derivados.C);
    const envolvente = DSP.demodularEnvolvente(filtrada, VENTANA_ENVOLVENTE);
    const ventanaPost = Math.max(3, Math.round(fs / (estado.cortePostDemod_kHz * 1000)));
    const demodSuavizada = DSP.promedioMovil(envolvente, ventanaPost);
    const demodulada = DSP.normalizar(demodSuavizada);

    estado.resultado = {
      mezcla: mezcla, filtrada: filtrada, demodulada: demodulada,
      fs: fs, R: derivados.R, L: derivados.L, C: derivados.C, fRes: derivados.fRes
    };

    dibujarOsciloscopio();
    dibujarEspectro();
    actualizarSalidaAudio(demodulada, fs);

    $('msg-estado').textContent = 'Listo — ' + duracionMax.toFixed(1) + 's procesados.';
  } catch (err) {
    console.error(err);
    $('msg-estado').textContent = 'Ocurrió un error al procesar. Mirá la consola del navegador (F12) para más detalle.';
  } finally {
    mostrarCargando(false);
  }
}

function actualizarSalidaAudio(demodulada, fs) {
  const blob = DSP.codificarWav(demodulada, fs);
  const url = URL.createObjectURL(blob);
  const audioEl = $('audio-demodulado');
  if (audioEl.dataset.urlAnterior) URL.revokeObjectURL(audioEl.dataset.urlAnterior);
  audioEl.src = url;
  audioEl.dataset.urlAnterior = url;

  const btn = $('btn-descargar');
  btn.disabled = false;
  btn.onclick = () => {
    const a = document.createElement('a');
    a.href = url;
    a.download = 'radio_sintonizada.wav';
    document.body.appendChild(a);
    a.click();
    a.remove();
  };
}

// ---------------------------------------------------------------------
// Controles: helpers de wiring
// ---------------------------------------------------------------------
function vincularParSlider(idSlider, idNumero, onChange) {
  const slider = $(idSlider), numero = $(idNumero);
  const sync = (valor) => { slider.value = valor; numero.value = valor; onChange(parseFloat(valor)); };
  slider.addEventListener('input', () => sync(slider.value));
  numero.addEventListener('input', () => { if (numero.value !== '') sync(numero.value); });
}

function vincularSliderConLectura(idSlider, idLectura, decimales, onChange) {
  const slider = $(idSlider), lectura = $(idLectura);
  const actualizar = () => {
    const v = parseFloat(slider.value);
    lectura.textContent = v.toFixed(decimales);
    onChange(v);
  };
  slider.addEventListener('input', actualizar);
  actualizar();
}

// ---------------------------------------------------------------------
// Fundamento físico: toggle + render KaTeX perezoso
// ---------------------------------------------------------------------
function alternarFisica() {
  const btn = $('btn-toggle-fisica');
  const contenido = $('fisica-contenido');
  const expandido = btn.getAttribute('aria-expanded') === 'true';
  btn.setAttribute('aria-expanded', String(!expandido));
  contenido.hidden = expandido;
  if (!expandido && !contenido.dataset.renderizado) {
    renderizarFormulas();
    contenido.dataset.renderizado = '1';
  }
}

function renderizarFormulas(intentos) {
  intentos = intentos || 0;
  if (typeof katex === 'undefined') {
    if (intentos < 15) setTimeout(() => renderizarFormulas(intentos + 1), 200);
    return;
  }
  document.querySelectorAll('.formula').forEach((el) => {
    try { katex.render(el.dataset.tex, el, { displayMode: true, throwOnError: false }); }
    catch (e) { console.error('Error renderizando fórmula:', e); }
  });
}

// ---------------------------------------------------------------------
// Inicialización
// ---------------------------------------------------------------------
function inicializar() {
  crearSlotsDeCanal();
  $('circuit-holder').innerHTML = SVG_CIRCUITO;

  vincularParSlider('slider-frecuencia-recepcion', 'input-frecuencia-recepcion', (v) => {
    estado.frecuenciaRecepcion = v;
    actualizarDerivadosRLC();
    dibujarDial();
    actualizarDiagnosticoDial();
  });
  vincularParSlider('slider-L', 'input-L', (v) => {
    estado.L_mH = v;
    actualizarDerivadosRLC();
    dibujarDial();
    actualizarDiagnosticoDial();
  });
  vincularParSlider('slider-R', 'input-R', (v) => {
    estado.R_ohm = v;
    actualizarDerivadosRLC();
    dibujarDial();
    actualizarDiagnosticoDial();
  });
  vincularParSlider('slider-C', 'input-C', (v) => {
    estado.C_nF = v;
    if (estado.modoAvanzado) {
      actualizarDerivadosRLC();
      dibujarDial();
      actualizarDiagnosticoDial();
    }
  });

  $('check-modo-avanzado').addEventListener('change', (e) => {
    estado.modoAvanzado = e.target.checked;
    const desactivar = !estado.modoAvanzado;
    $('slider-C').disabled = desactivar;
    $('input-C').disabled = desactivar;
    $('tag-c-auto').style.display = estado.modoAvanzado ? 'none' : 'inline-block';
    $('input-frecuencia-recepcion').disabled = estado.modoAvanzado;
    $('slider-frecuencia-recepcion').disabled = estado.modoAvanzado;
    actualizarDerivadosRLC();
    dibujarDial();
    actualizarDiagnosticoDial();
  });

  vincularSliderConLectura('input-indice-mod', 'disp-indice-mod', 2, (v) => {
    estado.indiceModulacion = v;
    $('nota-sobremodulacion').hidden = v <= 1.0;
  });
  vincularSliderConLectura('input-ancho-audio', 'disp-ancho-audio', 1, (v) => { estado.anchoBandaAudio_kHz = v; });
  vincularSliderConLectura('input-corte-post', 'disp-corte-post', 1, (v) => { estado.cortePostDemod_kHz = v; });

  document.querySelectorAll('#ventana-tiempo-botones .chip').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('#ventana-tiempo-botones .chip').forEach((b) => b.classList.remove('is-active'));
      btn.classList.add('is-active');
      estado.ventanaTiempoMs = parseFloat(btn.dataset.ms);
      dibujarOsciloscopio();
    });
  });

  $('btn-procesar').addEventListener('click', procesarYDemodular);
  $('btn-toggle-fisica').addEventListener('click', alternarFisica);
  $('btn-toggle-fisica').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); alternarFisica(); }
  });

  actualizarDerivadosRLC();
  dibujarDial();
  actualizarDiagnosticoDial();

  window.addEventListener('resize', debounce(() => {
    dibujarDial();
    if (estado.resultado) { dibujarOsciloscopio(); dibujarEspectro(); }
  }, 200));
}

document.addEventListener('DOMContentLoaded', inicializar);
