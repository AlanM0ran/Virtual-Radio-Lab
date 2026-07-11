/* ==========================================================================
   dsp.js — Núcleo de procesamiento de señales del Sintonizador RLC·AM
   ==========================================================================
   Funciones puras (sin efectos de lado, sin DOM) para:
     - FFT radix-2 (Cooley-Tukey, iterativa, in-place)
     - Remuestreo lineal
     - Modulación AM y filtro RLC serie
     - Demodulación por envolvente
     - Codificación WAV (PCM 16 bits)

   Convención de unidades: todas las frecuencias en Hz, L en Henry,
   C en Faradios, R en Ohms, salvo que se indique lo contrario.
   ========================================================================== */

const DSP = (() => {

  // ------------------------------------------------------------------
  // FFT radix-2 (Cooley-Tukey), iterativa, in-place.
  // re, im: Float64Array de igual longitud N = potencia de 2.
  // inverse = true → antitransformada (con normalización 1/N).
  // ------------------------------------------------------------------
  function fft(re, im, inverse) {
    const n = re.length;

    // Permutación bit-reversal
    for (let i = 1, j = 0; i < n; i++) {
      let bit = n >> 1;
      for (; j & bit; bit >>= 1) j ^= bit;
      j ^= bit;
      if (i < j) {
        let t = re[i]; re[i] = re[j]; re[j] = t;
        t = im[i]; im[i] = im[j]; im[j] = t;
      }
    }

    // Mariposas (butterflies) por etapas, con recurrencia de twiddle factors
    for (let len = 2; len <= n; len <<= 1) {
      const ang = (inverse ? 2 : -2) * Math.PI / len;
      const wr0 = Math.cos(ang), wi0 = Math.sin(ang);
      const half = len >> 1;
      for (let i = 0; i < n; i += len) {
        let wr = 1, wi = 0;
        for (let k = 0; k < half; k++) {
          const idxA = i + k, idxB = i + k + half;
          const ur = re[idxA], ui = im[idxA];
          const vr = re[idxB] * wr - im[idxB] * wi;
          const vi = re[idxB] * wi + im[idxB] * wr;
          re[idxA] = ur + vr; im[idxA] = ui + vi;
          re[idxB] = ur - vr; im[idxB] = ui - vi;
          const nwr = wr * wr0 - wi * wi0;
          const nwi = wr * wi0 + wi * wr0;
          wr = nwr; wi = nwi;
        }
      }
    }

    if (inverse) {
      for (let i = 0; i < n; i++) { re[i] /= n; im[i] /= n; }
    }
  }

  function nextPow2(n) {
    let p = 1;
    while (p < n) p <<= 1;
    return p;
  }

  // ------------------------------------------------------------------
  // Remuestreo por interpolación lineal (equivalente a np.interp del
  // script original). Preserva la duración en segundos.
  // ------------------------------------------------------------------
  function remuestrear(x, fsOrigen, fsDestino) {
    if (fsOrigen === fsDestino) return Float64Array.from(x);
    const nOrigen = x.length;
    const duracion = nOrigen / fsOrigen;
    const nDestino = Math.max(1, Math.round(duracion * fsDestino));
    const y = new Float64Array(nDestino);
    for (let i = 0; i < nDestino; i++) {
      const pos = (nDestino === 1) ? 0 : i * (nOrigen - 1) / (nDestino - 1);
      const i0 = Math.floor(pos);
      const i1 = Math.min(i0 + 1, nOrigen - 1);
      const frac = pos - i0;
      y[i] = x[i0] * (1 - frac) + x[i1] * frac;
    }
    return y;
  }

  // ------------------------------------------------------------------
  // Filtro pasabajos de un polo (equivalente a un RC analógico):
  // y[n] = y[n-1] + alpha*(x[n]-y[n-1]),  alpha = dt/(RC+dt)
  // Se usa para limitar el ancho de banda del audio ANTES de modular
  // (tal como se limita el audio a pocos kHz en AM real, evitando que
  // las bandas laterales aliasen contra Nyquist).
  // ------------------------------------------------------------------
  function pasabajosUnPolo(x, fs, fCorte) {
    const n = x.length;
    const y = new Float64Array(n);
    const rc = 1 / (2 * Math.PI * fCorte);
    const dt = 1 / fs;
    const alpha = dt / (rc + dt);
    y[0] = x[0] * alpha;
    for (let i = 1; i < n; i++) {
      y[i] = y[i - 1] + alpha * (x[i] - y[i - 1]);
    }
    return y;
  }

  // ------------------------------------------------------------------
  // Modulación AM: y(t) = [1 + m·x(t)]·cos(2π·fc·t)
  // audio ya debe venir limitado en banda. N = cantidad de muestras
  // de salida (se rellena con cero si audio es más corto).
  // ------------------------------------------------------------------
  function modularAM(audio, fc, m, N, fs) {
    const y = new Float64Array(N);
    const dt = 1 / fs;
    for (let n = 0; n < N; n++) {
      const t = n * dt;
      const a = n < audio.length ? audio[n] : 0;
      y[n] = (1 + m * a) * Math.cos(2 * Math.PI * fc * t);
    }
    return y;
  }

  // ------------------------------------------------------------------
  // Respuesta en frecuencia de un RLC serie (transferencia de corriente,
  // H = I/V = 1/Z): Z(f) = R + j(ωL - 1/(ωC)),  ω = 2πf
  // En f=0 el capacitor es un circuito abierto ⇒ H(0) = 0 exactamente.
  // ------------------------------------------------------------------
  function respuestaRLC(freq, R, L, C) {
    if (freq === 0) return { re: 0, im: 0 };
    const omega = 2 * Math.PI * freq;
    const reactancia = omega * L - 1 / (omega * C);
    const zre = R, zim = reactancia;
    const denom = zre * zre + zim * zim;
    return { re: zre / denom, im: -zim / denom };
  }

  function calcularFResonancia(L, C) {
    return 1 / (2 * Math.PI * Math.sqrt(L * C));
  }

  function calcularC(fResonancia, L) {
    const w = 2 * Math.PI * fResonancia;
    return 1 / (w * w * L);
  }

  function calcularQ(fResonancia, L, R) {
    return (2 * Math.PI * fResonancia * L) / R;
  }

  // ------------------------------------------------------------------
  // Aplica el filtro RLC a una señal real vía FFT/IFFT:
  //   Y(f) = H(f)·X(f)  ;  y(t) = IFFT[Y(f)]
  // Se hace zero-padding a la potencia de 2 superior.
  // ------------------------------------------------------------------
  function aplicarFiltroRLC(senal, fs, R, L, C) {
    const n = senal.length;
    const N = nextPow2(n);
    const re = new Float64Array(N);
    const im = new Float64Array(N);
    re.set(senal);

    fft(re, im, false);

    const mitad = N / 2;
    for (let k = 0; k < N; k++) {
      const freq = (k < mitad ? k : k - N) * fs / N;
      const H = respuestaRLC(freq, R, L, C);
      const nr = re[k] * H.re - im[k] * H.im;
      const ni = re[k] * H.im + im[k] * H.re;
      re[k] = nr; im[k] = ni;
    }

    fft(re, im, true);
    return re.slice(0, n);
  }

  // ------------------------------------------------------------------
  // Promedio móvil centrado, modo 'same' (igual longitud de entrada y
  // salida), rellenando con cero fuera de los bordes — mismo criterio
  // que np.convolve(x, ones(N)/N, mode='same').
  // ------------------------------------------------------------------
  function promedioMovil(x, ventana) {
    const n = x.length;
    if (ventana <= 1) return Float64Array.from(x);
    const y = new Float64Array(n);
    const mitadIzq = Math.floor((ventana - 1) / 2);
    const mitadDer = ventana - 1 - mitadIzq;

    let suma = 0;
    for (let k = -mitadIzq; k <= mitadDer; k++) {
      if (k >= 0 && k < n) suma += x[k];
    }
    y[0] = suma / ventana;
    for (let i = 1; i < n; i++) {
      const idxSale = i - 1 - mitadIzq;
      const idxEntra = i + mitadDer;
      if (idxSale >= 0 && idxSale < n) suma -= x[idxSale];
      if (idxEntra >= 0 && idxEntra < n) suma += x[idxEntra];
      y[i] = suma / ventana;
    }
    return y;
  }

  // ------------------------------------------------------------------
  // Demodulación por envolvente: rectificación + pasabajos (promedio
  // móvil de ventana fija, pensado para el rango de portadoras de este
  // laboratorio — ver nota en app.js).
  // ------------------------------------------------------------------
  function demodularEnvolvente(senal, ventanaFija) {
    const n = senal.length;
    const rect = new Float64Array(n);
    for (let i = 0; i < n; i++) rect[i] = Math.abs(senal[i]);
    return promedioMovil(rect, ventanaFija);
  }

  function normalizar(x) {
    let maxVal = 0;
    for (let i = 0; i < x.length; i++) {
      const a = Math.abs(x[i]);
      if (a > maxVal) maxVal = a;
    }
    const y = new Float64Array(x.length);
    const escala = maxVal > 1e-12 ? 1 / maxVal : 1;
    for (let i = 0; i < x.length; i++) y[i] = x[i] * escala;
    return y;
  }

  // ------------------------------------------------------------------
  // Codifica un Float64/32Array (rango ~[-1,1]) como WAV PCM 16 bits
  // mono. Devuelve un Blob reproducible/descargable.
  // ------------------------------------------------------------------
  function codificarWav(samples, fs) {
    const n = samples.length;
    const bytesPerSample = 2;
    const byteRate = fs * bytesPerSample;
    const dataSize = n * bytesPerSample;
    const buffer = new ArrayBuffer(44 + dataSize);
    const view = new DataView(buffer);

    const escribirStr = (offset, str) => {
      for (let i = 0; i < str.length; i++) view.setUint8(offset + i, str.charCodeAt(i));
    };

    escribirStr(0, 'RIFF');
    view.setUint32(4, 36 + dataSize, true);
    escribirStr(8, 'WAVE');
    escribirStr(12, 'fmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, 1, true);
    view.setUint32(24, fs, true);
    view.setUint32(28, byteRate, true);
    view.setUint16(32, bytesPerSample, true);
    view.setUint16(34, 16, true);
    escribirStr(36, 'data');
    view.setUint32(40, dataSize, true);

    let offset = 44;
    for (let i = 0; i < n; i++) {
      const s = Math.max(-1, Math.min(1, samples[i]));
      view.setInt16(offset, s < 0 ? s * 0x8000 : s * 0x7fff, true);
      offset += 2;
    }
    return new Blob([buffer], { type: 'audio/wav' });
  }

  return {
    fft, nextPow2, remuestrear, pasabajosUnPolo, modularAM,
    respuestaRLC, calcularFResonancia, calcularC, calcularQ,
    aplicarFiltroRLC, promedioMovil, demodularEnvolvente,
    normalizar, codificarWav
  };
})();

// Exportar para poder testear con Node sin afectar el uso como <script> plano en el navegador
if (typeof module !== 'undefined' && module.exports) module.exports = DSP;
