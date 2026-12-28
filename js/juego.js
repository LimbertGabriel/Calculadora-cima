// Motor de "Mi Huerto CIMA": simulación hidropónica en invernadero por turnos
// (cada día tiene dos fases: día y noche).
// Lógica pura, sin navegador, para poder probarla con Node.

(function (root) {
  const Calc = root.EcoCalc || (typeof require === 'function' ? require('./calc.js') : null);

  const LITROS = 20;
  const AGUA_GRIFO = { ph: 7.2, ec: 0.2 };
  const DOSIS_EC = 0.3; // EC que sube cada dosis de nutrientes en el tanque de 20 L
  const DOSIS_FRACCION = 0.25; // cada dosis es 1/4 de la dosis completa de la calculadora
  const PASO_PH = 0.3;
  const TEMP_IDEAL = [16, 26];
  const NIVEL_MINIMO = 30;

  // Parámetros de juego por cultivo; los rangos de pH/EC vienen de la calculadora.
  // `gramos` es lo que rinde una planta cosechada con salud perfecta.
  const PLANTAS = {
    lechuga: { dias: 7, gramos: 250, xp: 20, nivel: 1 },
    acelga: { dias: 8, gramos: 400, xp: 25, nivel: 2 },
    kale: { dias: 9, gramos: 250, xp: 25, nivel: 3 },
    apio: { dias: 11, gramos: 600, xp: 40, nivel: 4 },
    fresa: { dias: 12, gramos: 300, xp: 45, nivel: 5 },
    tomate: { dias: 14, gramos: 900, xp: 60, nivel: 6 },
  };

  // `efecto` es el texto corto que se muestra en cada botón.
  const INSUMOS = {
    nutrientes: { nombre: 'Nutrientes A + B + C', efecto: 'Sube la EC' },
    phMenos: { nombre: 'Ácido nítrico', efecto: 'Baja el pH' },
    phMas: { nombre: 'Hidróxido de potasio', efecto: 'Sube el pH' },
    agua: { nombre: 'Rellenar agua', efecto: 'Llena y diluye' },
    cambio: { nombre: 'Cambiar toda el agua', efecto: 'Agua nueva' },
    tratamiento: { nombre: 'Jabón potásico', efecto: 'Quita plagas' },
  };

  // Las mejoras se desbloquean al subir de nivel. `niveles[k]` es el nivel que pide la unidad k + 1.
  const MEJORAS = {
    modulo: { nombre: 'Módulo extra (+3 macetas)', niveles: [2, 5], descripcion: 'Más espacio para cultivar.' },
    aislado: { nombre: 'Tanque aislado', niveles: [2], descripcion: 'La temperatura del agua cambia mucho menos.' },
    dosificador: { nombre: 'Dosificador automático', niveles: [3], descripcion: 'Agrega nutrientes solo cuando la EC baja.' },
    controladorPh: { nombre: 'Controlador de pH', niveles: [4], descripcion: 'Corrige el pH solo cada día.' },
  };

  const LOGROS = {
    primeraCosecha: { nombre: 'Primera cosecha', descripcion: 'Cosecha tu primera planta.' },
    semanaPerfecta: { nombre: 'Semana perfecta', descripcion: '7 días seguidos con todo en rango.' },
    diezCosechas: { nombre: 'Huerto productivo', descripcion: 'Cosecha 10 plantas.' },
    coleccion: { nombre: 'Colección completa', descripcion: 'Cosecha los 6 cultivos.' },
    pedidos: { nombre: 'Clientes felices', descripcion: 'Entrega 5 pedidos.' },
    sinHeladas: { nombre: 'Guardián del invernadero', descripcion: 'Protege tus plantas de 5 heladas.' },
    kilo: { nombre: 'Primer kilo', descripcion: 'Cosecha 1 kg en total.' },
    calidad: { nombre: 'Cosecha de primera', descripcion: 'Cosecha una planta con 95 % de calidad o más.' },
  };

  const MACETAS_INICIALES = 6;

  function nuevoJuego(semilla = Date.now(), region = 'occidente') {
    const j = {
      version: 1,
      dia: 1,
      xp: 0,
      semilla: semilla >>> 0,
      agua: { ph: AGUA_GRIFO.ph, ec: AGUA_GRIFO.ec, nivel: 100, temp: 20 },
      plaga: false,
      macetas: Array(MACETAS_INICIALES).fill(null),
      mejoras: {},
      racha: 0,
      stats: { cosechas: 0, gramos: 0, cultivos: {}, mejorCalidad: 0 },
      logros: {},
      eventos: ['¡Bienvenido a tu invernadero! El tanque tiene agua del grifo: agrega nutrientes y baja el pH antes de sembrar.'],
      region,
      fase: 'dia',
      invernadero: nuevoInvernadero(),
      heladasEvitadas: 0,
      regionElegida: false,
      pedidos: 0,
    };
    sortearPronostico(j);
    nuevoPedido(j);
    return j;
  }

  // Generador pseudoaleatorio con estado guardado (mulberry32), para simulaciones reproducibles.
  function aleatorio(j) {
    j.semilla = (j.semilla + 0x6d2b79f5) >>> 0;
    let t = j.semilla;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  const r2 = (v) => Math.round(v * 100) / 100;
  const limitar = (v, min, max) => Math.min(max, Math.max(min, v));

  function nivelJugador(j) {
    return 1 + Math.floor(j.xp / 100);
  }

  function rangoDe(cultivo) {
    const c = Calc.CULTIVOS[cultivo];
    return { ph: c.ph, ec: c.ec };
  }

  // Rango común a todos los cultivos plantados (vivos). null si no son compatibles.
  function rangoTanque(j) {
    const vivos = j.macetas.filter((m) => m && !m.muerta).map((m) => m.cultivo);
    const cultivos = vivos.length ? [...new Set(vivos)] : ['lechuga'];
    const r = { ph: [-Infinity, Infinity], ec: [-Infinity, Infinity] };
    for (const c of cultivos) {
      const rc = rangoDe(c);
      for (const k of ['ph', 'ec']) {
        r[k] = [Math.max(r[k][0], rc[k][0]), Math.min(r[k][1], rc[k][1])];
      }
    }
    r.compatible = r.ph[0] <= r.ph[1] && r.ec[0] <= r.ec[1];
    r.cultivos = cultivos;
    return r;
  }

  function distancia(valor, [min, max]) {
    if (valor < min) return min - valor;
    if (valor > max) return valor - max;
    return 0;
  }

  // Lista de problemas actuales del tanque para una planta (o el tanque en general).
  function diagnostico(j, cultivo) {
    const a = j.agua;
    const problemas = [];
    const r = cultivo ? rangoDe(cultivo) : rangoTanque(j);
    if (a.ph > r.ph[1]) problemas.push({ tipo: 'phAlto', texto: `pH alto (${a.ph.toFixed(1)}). Agrega ácido nítrico.` });
    if (a.ph < r.ph[0]) problemas.push({ tipo: 'phBajo', texto: `pH bajo (${a.ph.toFixed(1)}). Agrega agua o hidróxido de potasio.` });
    if (a.ec > r.ec[1]) problemas.push({ tipo: 'ecAlta', texto: `EC alta (${a.ec.toFixed(1)}). Agrega agua para diluir.` });
    if (a.ec < r.ec[0]) problemas.push({ tipo: 'ecBaja', texto: `EC baja (${a.ec.toFixed(1)}). Agrega nutrientes.` });
    if (a.nivel < NIVEL_MINIMO) problemas.push({ tipo: 'nivel', texto: `Nivel de agua muy bajo (${Math.round(a.nivel)} %). Rellena el tanque.` });
    if (a.temp > TEMP_IDEAL[1]) problemas.push({ tipo: 'calor', texto: `Agua caliente (${a.temp.toFixed(0)} °C): menos oxígeno para las raíces.` });
    if (a.temp < TEMP_IDEAL[0]) problemas.push({ tipo: 'frio', texto: `Agua fría (${a.temp.toFixed(0)} °C): las plantas crecen lento.` });
    if (j.plaga) problemas.push({ tipo: 'plaga', texto: 'Hay pulgones en tus plantas. Aplica jabón potásico.' });
    return problemas;
  }

  function error(mensaje) {
    return { ok: false, mensaje };
  }

  // Dosis real equivalente, para enseñar a usar la calculadora.
  function dosisReal() {
    const d = Calc.calcularDosis({ litros: LITROS });
    const ml = {};
    for (const parte of Calc.PARTES) ml[parte] = d.ml[parte] * DOSIS_FRACCION;
    return ml;
  }

  function usarInsumo(j, id) {
    const insumo = INSUMOS[id];
    if (!insumo) return error('Insumo desconocido.');
    const a = j.agua;
    if (id === 'tratamiento' && !j.plaga) return error('No hay plaga que tratar.');
    const ecAlta = a.ec > rangoTanque(j).ec[1];
    if (id === 'agua' && a.nivel >= 99 && !ecAlta) return error('El tanque ya está lleno.');

    let mensaje;
    switch (id) {
      case 'nutrientes': {
        a.ec = r2(a.ec + DOSIS_EC * (100 / a.nivel));
        const d = dosisReal();
        mensaje = `EC sube a ${a.ec.toFixed(1)}. En la vida real: ${d.A} mL de A, ${d.B} mL de B y ${d.C} mL de C en ${LITROS} L.`;
        break;
      }
      case 'phMenos':
        a.ph = r2(a.ph - PASO_PH);
        mensaje = `pH baja a ${a.ph.toFixed(1)}.`;
        break;
      case 'phMas':
        a.ph = r2(a.ph + PASO_PH);
        mensaje = `pH sube a ${a.ph.toFixed(1)}.`;
        break;
      case 'agua':
        if (a.nivel >= 99) a.nivel = 75; // sacas la cuarta parte de la solución antes de reponer
        a.ec = r2((a.ec * a.nivel) / 100);
        a.ph = r2((a.ph * a.nivel + AGUA_GRIFO.ph * (100 - a.nivel)) / 100);
        a.nivel = 100;
        mensaje = `Tanque lleno. La EC se diluye a ${a.ec.toFixed(1)}.`;
        break;
      case 'cambio':
        Object.assign(a, { ph: AGUA_GRIFO.ph, ec: AGUA_GRIFO.ec, nivel: 100 });
        mensaje = 'Agua nueva. Recuerda: agrega nutrientes y ajusta el pH.';
        break;
      case 'tratamiento':
        j.plaga = false;
        mensaje = 'Plaga controlada.';
        break;
    }
    return { ok: true, mensaje };
  }

  function sembrar(j, indice, cultivo) {
    const p = PLANTAS[cultivo];
    if (!p) return error('Cultivo desconocido.');
    if (indice < 0 || indice >= j.macetas.length) return error('Maceta inválida.');
    if (j.macetas[indice]) return error('Esa maceta está ocupada.');
    if (nivelJugador(j) < p.nivel) return error(`Se desbloquea en el nivel ${p.nivel}.`);
    j.macetas[indice] = { cultivo, crecimiento: 0, salud: 100, sumaSalud: 0, dias: 0, muerta: false };
    return { ok: true, mensaje: `Sembraste ${Calc.CULTIVOS[cultivo].nombre.toLowerCase()}.` };
  }

  function cosechar(j, indice) {
    const m = j.macetas[indice];
    if (!m || m.muerta || m.crecimiento < 100) return error('Esta planta aún no está lista.');
    const p = PLANTAS[m.cultivo];
    const calidad = m.dias ? m.sumaSalud / m.dias / 100 : 1;
    const gramos = Math.round(p.gramos * (0.5 + 0.5 * calidad));
    const pct = Math.round(calidad * 100);
    j.xp += p.xp;
    j.stats.cosechas += 1;
    j.stats.gramos += gramos;
    j.stats.cultivos[m.cultivo] = (j.stats.cultivos[m.cultivo] || 0) + 1;
    j.stats.mejorCalidad = Math.max(j.stats.mejorCalidad || 0, pct);
    j.macetas[indice] = null;
    const pedido = avanzarPedido(j, m.cultivo, pct);
    const consejo = pct >= 90 ? '¡Excelente manejo!' : pct >= 70 ? 'Buen trabajo.' : 'Mantén el pH y la EC en rango para cosechar más.';
    return { ok: true, mensaje: `Cosechaste ${gramos} g de ${Calc.CULTIVOS[m.cultivo].nombre.toLowerCase()} con ${pct} % de calidad. ${consejo}`, gramos, calidad: pct, pedido };
  }

  function retirar(j, indice) {
    if (!j.macetas[indice]) return error('La maceta está vacía.');
    j.macetas[indice] = null;
    return { ok: true, mensaje: 'Maceta liberada.' };
  }

  // Nivel que pide la siguiente unidad de una mejora (null si ya está completa).
  function nivelMejora(j, id) {
    const mejora = MEJORAS[id];
    const actual = j.mejoras[id] || 0;
    return actual < mejora.niveles.length ? mejora.niveles[actual] : null;
  }

  function instalarMejora(j, id) {
    const mejora = MEJORAS[id];
    if (!mejora) return error('Mejora desconocida.');
    const actual = j.mejoras[id] || 0;
    const nivel = nivelMejora(j, id);
    if (nivel == null) return error('Ya tienes esta mejora.');
    if (nivelJugador(j) < nivel) return error(`Se desbloquea en el nivel ${nivel}.`);
    j.mejoras[id] = actual + 1;
    if (id === 'modulo') j.macetas.push(null, null, null);
    return { ok: true, mensaje: `Instalaste: ${mejora.nombre}.` };
  }

  // Penalización diaria de salud para una planta según el estado del agua.
  function efectoSalud(j, cultivo) {
    const a = j.agua;
    const r = rangoDe(cultivo);
    let delta = 4;
    delta -= distancia(a.ph, r.ph) * 20;
    delta -= distancia(a.ec, r.ec) * 25;
    if (a.nivel < NIVEL_MINIMO) delta -= 15;
    if (a.temp > TEMP_IDEAL[1] || a.temp < TEMP_IDEAL[0]) delta -= 5;
    if (j.plaga) delta -= 8;
    return delta;
  }

  function automatizar(j, eventos) {
    const r = rangoTanque(j);
    if (!r.compatible) return;
    const a = j.agua;
    if (j.mejoras.dosificador && a.ec < r.ec[0]) {
      a.ec = r2(a.ec + DOSIS_EC * (100 / a.nivel));
      eventos.push('El dosificador agregó nutrientes.');
    }
    if (j.mejoras.controladorPh) {
      const objetivo = (r.ph[0] + r.ph[1]) / 2;
      if (distancia(a.ph, r.ph) > 0) {
        a.ph = r2(objetivo);
        eventos.push('El controlador corrigió el pH.');
      }
    }
  }


  // ---------- Invernadero y clima de Bolivia ----------
  // Occidente (Altiplano): heladas y viento. Oriente (llanos): calor, humedad y surazos.
  const REGIONES = {
    occidente: { nombre: 'Occidente (Altiplano)' },
    oriente: { nombre: 'Oriente (llanos)' },
  };

  // Pronósticos por región y fase: temperatura exterior, ganancia de calor del sol,
  // y si trae viento, humedad o helada. `prob` es la probabilidad relativa.
  const PRONOSTICOS = {
    occidente: {
      dia: [
        { id: 'soleado', texto: 'Día soleado', ext: [14, 18], sol: 14, prob: 55 },
        { id: 'viento', texto: 'Viento fuerte', ext: [10, 14], sol: 12, viento: true, prob: 25 },
        { id: 'nublado', texto: 'Día nublado y frío', ext: [8, 12], sol: 7, prob: 20 },
      ],
      noche: [
        { id: 'helada', texto: 'Helada', ext: [-6, -1], prob: 45 },
        { id: 'fria', texto: 'Noche fría', ext: [0, 4], prob: 40 },
        { id: 'viento', texto: 'Noche con viento', ext: [1, 4], viento: true, prob: 15 },
      ],
    },
    oriente: {
      dia: [
        { id: 'caluroso', texto: 'Día muy caluroso', ext: [31, 34], sol: 7, prob: 45 },
        { id: 'humedo', texto: 'Día húmedo', ext: [28, 31], sol: 6, humedo: true, prob: 35 },
        { id: 'lluvia', texto: 'Lluvia con viento', ext: [24, 27], sol: 4, viento: true, humedo: true, prob: 20 },
      ],
      noche: [
        { id: 'calida', texto: 'Noche cálida', ext: [22, 25], prob: 50 },
        { id: 'humeda', texto: 'Noche húmeda', ext: [20, 23], humedo: true, prob: 40 },
        { id: 'surazo', texto: 'Surazo (viento frío del sur)', ext: [10, 14], viento: true, prob: 10 },
      ],
    },
  };

  const CONFORT_AIRE = [8, 30];

  function nuevoInvernadero() {
    return { cortinas: false, ventanas: false, manta: false };
  }

  function sortearPronostico(j) {
    const lista = PRONOSTICOS[j.region][j.fase];
    const total = lista.reduce((t, x) => t + x.prob, 0);
    let r = aleatorio(j) * total;
    let elegido = lista[lista.length - 1];
    for (const x of lista) {
      if (r < x.prob) { elegido = x; break; }
      r -= x.prob;
    }
    const ext = Math.round(elegido.ext[0] + aleatorio(j) * (elegido.ext[1] - elegido.ext[0]));
    j.pronostico = { id: elegido.id, texto: elegido.texto, ext, sol: elegido.sol || 0, viento: !!elegido.viento, humedo: !!elegido.humedo, helada: ext < 0 };
  }

  // Temperatura del aire dentro del invernadero y la que sienten las plantas con esta configuración.
  function climaInvernadero(j, config = j.invernadero) {
    const pr = j.pronostico;
    const dia = j.fase === 'dia';
    let aire = pr.ext + (dia ? pr.sol : 6);
    if (config.ventanas) aire -= dia ? 6 : 3;
    if (config.cortinas) aire -= dia ? 4 : 3;
    // La manta térmica abriga a las plantas de noche; de día les quita luz.
    const plantas = aire + (config.manta && !dia ? 8 : 0);
    return { aire: Math.round(aire), plantas: Math.round(plantas) };
  }

  // Daño a la salud de las plantas por el clima de esta fase (0 = sin daño) y los motivos.
  function efectoClima(j, config = j.invernadero) {
    const pr = j.pronostico;
    const { plantas } = climaInvernadero(j, config);
    const motivos = [];
    let dano = 0;
    if (plantas < 0) { dano += 30; motivos.push(`helada dentro del invernadero (${plantas} °C)`); }
    else if (plantas < 4) { dano += 12; motivos.push(`mucho frío (${plantas} °C)`); }
    else if (plantas < CONFORT_AIRE[0]) { dano += 4; motivos.push(`frío (${plantas} °C)`); }
    else if (plantas > 34) { dano += 18; motivos.push(`calor excesivo (${plantas} °C)`); }
    else if (plantas > CONFORT_AIRE[1]) { dano += 8; motivos.push(`calor (${plantas} °C)`); }
    if (pr.viento && config.cortinas) { dano += 10; motivos.push('el viento entró por las cortinas abiertas'); }
    if (pr.humedo && !config.ventanas) { dano += 8; motivos.push('humedad encerrada: riesgo de hongos'); }
    if (config.manta && j.fase === 'dia') { dano += 6; motivos.push('la manta térmica les quitó la luz del día'); }
    return { dano, motivos };
  }

  // Mejor configuración para la fase actual (sirve para dar consejos).
  function mejorConfiguracion(j) {
    let mejor = null;
    for (const cortinas of [false, true]) {
      for (const ventanas of [false, true]) {
        for (const manta of [false, true]) {
          const config = { cortinas, ventanas, manta };
          const { dano } = efectoClima(j, config);
          // Entre opciones sin daño, prefiere la temperatura más cómoda (cerca de 20 °C).
          const puntaje = dano * 100 + Math.abs(climaInvernadero(j, config).plantas - 20);
          if (!mejor || puntaje < mejor.puntaje) mejor = { config, dano, puntaje };
        }
      }
    }
    return mejor;
  }

  function cambiarInvernadero(j, control, valor) {
    if (!(control in j.invernadero)) return error('Control desconocido.');
    j.invernadero[control] = !!valor;
    return { ok: true };
  }

  function cambiarRegion(j, region) {
    if (!REGIONES[region]) return error('Región desconocida.');
    j.region = region;
    j.regionElegida = true;
    sortearPronostico(j);
    return { ok: true, mensaje: `Tu invernadero ahora está en ${REGIONES[region].nombre}.` };
  }

  // Avanza media jornada: aplica el clima de la fase actual y pasa a la siguiente.
  // Al terminar la noche corre el día completo (crecimiento, agua, plagas).
  function pasarFase(j) {
    const eventos = [];
    const { dano, motivos } = efectoClima(j);
    const vivas = j.macetas.filter((m) => m && !m.muerta);
    const { aire } = climaInvernadero(j);

    // El agua del tanque se acerca a la temperatura del aire (menos si está aislado).
    const a = j.agua;
    a.temp = r2(limitar(a.temp + (aire - a.temp) * (j.mejoras.aislado ? 0.1 : 0.25), 4, 36));
    if (j.pronostico.viento && j.invernadero.cortinas) a.nivel = r2(Math.max(0, a.nivel - 4));

    if (vivas.length && dano > 0) {
      for (const m of vivas) m.salud = r2(limitar(m.salud - dano, 0, 100));
      eventos.push(`${j.fase === 'dia' ? 'Durante el día' : 'Durante la noche'}: ${motivos.join('; ')}. Las plantas perdieron ${dano} de salud.`);
    } else if (vivas.length && j.pronostico.helada) {
      j.heladasEvitadas = (j.heladasEvitadas || 0) + 1;
      eventos.push(`Hubo helada afuera (${j.pronostico.ext} °C), pero tus plantas quedaron protegidas.`);
    }

    if (j.fase === 'dia') {
      j.fase = 'noche';
      sortearPronostico(j);
      j.eventos = eventos;
    } else {
      const delDia = pasarDia(j, { clima: true });
      j.fase = 'dia';
      sortearPronostico(j);
      j.eventos = [...eventos, ...delDia];
    }
    return j.eventos;
  }

  // Completa datos que faltan en partidas guardadas con versiones anteriores.
  const CULTIVO_REEMPLAZO = { albahaca: 'acelga', espinaca: 'kale' };
  function migrar(j) {
    if (!j.region) j.region = 'occidente';
    if (!j.fase) j.fase = 'dia';
    if (!j.invernadero) j.invernadero = nuevoInvernadero();
    if (j.heladasEvitadas == null) j.heladasEvitadas = 0;
    // La app ya no usa monedas.
    delete j.monedas;
    if (j.stats.mejorCalidad == null) j.stats.mejorCalidad = 0;
    for (const m of j.macetas) if (m && CULTIVO_REEMPLAZO[m.cultivo]) m.cultivo = CULTIVO_REEMPLAZO[m.cultivo];
    for (const [viejo, nuevo] of Object.entries(CULTIVO_REEMPLAZO)) {
      if (j.stats.cultivos[viejo]) {
        j.stats.cultivos[nuevo] = (j.stats.cultivos[nuevo] || 0) + j.stats.cultivos[viejo];
        delete j.stats.cultivos[viejo];
      }
    }
    if (!j.pronostico) sortearPronostico(j);
    if (j.regionElegida == null) j.regionElegida = j.dia > 1 || j.macetas.some(Boolean);
    if (!j.pedido) nuevoPedido(j);
    return j;
  }

  // Simula un día completo del tanque y las plantas. Con `clima: true` la temperatura del agua
  // la maneja el invernadero (pasarFase); sin él, varía al azar.
  function pasarDia(j, { clima = false } = {}) {
    const a = j.agua;
    const eventos = [];
    const vivas = j.macetas.filter((m) => m && !m.muerta);

    if (!clima) {
      // El tanque aislado acerca la temperatura del agua a 21 °C.
      const aislado = !!j.mejoras.aislado;
      a.temp += (aleatorio(j) - 0.5) * (aislado ? 1.2 : 4);
      a.temp += (21 - a.temp) * (aislado ? 0.5 : 0.15);
      a.temp = r2(limitar(a.temp, 10, 34));
    }

    // Evaporación y consumo: el agua baja, las sales se concentran y las plantas se comen los nutrientes.
    const nivelAntes = a.nivel;
    const consumoAgua = 3 + Math.max(0, a.temp - 20) * 0.4 + vivas.length * 0.8;
    a.nivel = r2(limitar(a.nivel - consumoAgua, 0, 100));
    if (a.nivel > 0) a.ec *= nivelAntes / a.nivel;
    const consumoNutrientes = vivas.reduce((t, m) => t + 0.015 + (m.crecimiento / 100) * 0.03, 0);
    a.ec = r2(Math.max(0, a.ec - consumoNutrientes));
    a.ph = r2(limitar(a.ph + 0.08 + aleatorio(j) * 0.12, 3, 9));

    // Plagas: más probables con calor.
    if (!j.plaga && vivas.length && aleatorio(j) < (a.temp > 26 ? 0.12 : 0.04)) {
      j.plaga = true;
      eventos.push('¡Aparecieron pulgones! Aplica jabón potásico.');
    }

    // Crecimiento y salud de cada planta.
    for (const m of vivas) {
      const p = PLANTAS[m.cultivo];
      m.salud = r2(limitar(m.salud + efectoSalud(j, m.cultivo), 0, 100));
      m.dias += 1;
      m.sumaSalud += m.salud;
      const nombre = Calc.CULTIVOS[m.cultivo].nombre;
      if (m.salud <= 0) {
        m.muerta = true;
        eventos.push(`Se murió una planta de ${nombre.toLowerCase()}.`);
        continue;
      }
      if (m.salud >= 40 && m.crecimiento < 100) {
        const antes = m.crecimiento;
        m.crecimiento = r2(Math.min(100, m.crecimiento + (100 / p.dias) * (0.5 + m.salud / 200)));
        if (antes < 100 && m.crecimiento >= 100) eventos.push(`¡${nombre} lista para cosechar!`);
      } else if (m.salud < 40) {
        eventos.push(`${nombre} está sufriendo y dejó de crecer.`);
      }
    }

    automatizar(j, eventos);

    // Racha de días perfectos (solo cuenta con plantas sembradas).
    const perfecto = vivas.length > 0 && diagnostico(j).length === 0 && rangoTanque(j).compatible;
    j.racha = perfecto ? j.racha + 1 : 0;

    j.dia += 1;
    j.eventos = eventos;
    return eventos;
  }

  // ---------- Pedidos ----------
  // Metas cortas: un cliente pide plantas con cierta calidad. No vencen; al completarlos se gana experiencia.
  const CLIENTES = ['Una familia del barrio', 'Una cafetería', 'Un restaurante', 'La feria del barrio', 'Una vecina'];

  function nuevoPedido(j) {
    const n = j.pedidos || 0;
    const abiertos = Object.keys(PLANTAS).filter((c) => PLANTAS[c].nivel <= nivelJugador(j));
    const cultivo = n === 0 ? 'lechuga' : abiertos[(n * 7 + j.dia) % abiertos.length];
    j.pedido = {
      cliente: CLIENTES[n % CLIENTES.length],
      cultivo,
      cantidad: Math.min(6, 4 + Math.floor(n / 2)),
      calidad: Math.min(90, 60 + n * 5),
      llevas: 0,
      xp: 40,
    };
  }

  // Suma una planta cosechada al pedido. Devuelve el pedido si quedó completo.
  function avanzarPedido(j, cultivo, calidad) {
    const p = j.pedido;
    if (!p || p.cultivo !== cultivo || calidad < p.calidad) return null;
    p.llevas += 1;
    if (p.llevas < p.cantidad) return null;
    j.xp += p.xp;
    j.pedidos = (j.pedidos || 0) + 1;
    nuevoPedido(j);
    return p;
  }

  // ---------- Acciones de todo el huerto ----------

  function sembrarTodas(j, cultivo) {
    let n = 0;
    for (let i = 0; i < j.macetas.length; i++) {
      if (j.macetas[i]) continue;
      const r = sembrar(j, i, cultivo);
      if (!r.ok) return r;
      n += 1;
    }
    if (!n) return error('No hay macetas vacías.');
    return { ok: true, n, mensaje: `Sembraste ${n} ${n === 1 ? 'planta' : 'plantas'} de ${Calc.CULTIVOS[cultivo].nombre.toLowerCase()}.` };
  }

  function cosecharTodas(j) {
    const cosechadas = [];
    const pedidos = [];
    j.macetas.forEach((m, i) => {
      if (!m || m.muerta || m.crecimiento < 100) return;
      const r = cosechar(j, i);
      cosechadas.push({ i, cultivo: m.cultivo, gramos: r.gramos, calidad: r.calidad });
      if (r.pedido) pedidos.push(r.pedido);
    });
    if (!cosechadas.length) return error('Todavía no hay plantas listas.');
    const gramos = cosechadas.reduce((t, c) => t + c.gramos, 0);
    const calidad = Math.round(cosechadas.reduce((t, c) => t + c.calidad, 0) / cosechadas.length);
    return { ok: true, cosechadas, gramos, calidad, pedidos };
  }

  function retirarMuertas(j) {
    const n = j.macetas.filter((m) => m && m.muerta).length;
    j.macetas = j.macetas.map((m) => (m && m.muerta ? null : m));
    return n ? { ok: true, mensaje: n === 1 ? 'Retiraste la planta muerta.' : `Retiraste ${n} plantas muertas.` } : error('No hay plantas muertas.');
  }

  // ---------- Guía: qué hacer ahora ----------
  // Devuelve UN solo paso. Las preguntas se responden con `responder`; así se aprende decidiendo.

  const opcion = (id, porque) => ({ id, texto: INSUMOS[id].nombre, porque });

  // Ordena las opciones siempre igual para el mismo día, pero sin que la correcta quede en el mismo lugar.
  function mezclar(j, lista) {
    const giro = (j.dia * 2 + (j.fase === 'noche' ? 1 : 0) + lista.length) % lista.length;
    return [...lista.slice(giro), ...lista.slice(0, giro)];
  }

  function describirClima(motivos) {
    const t = motivos.join(' y ');
    return t ? `Así habría ${t}.` : '';
  }

  function siguientePaso(j) {
    const a = j.agua;
    const r = rangoTanque(j);
    const vivas = j.macetas.filter((m) => m && !m.muerta);
    const listas = vivas.filter((m) => m.crecimiento >= 100).length;
    const muertas = j.macetas.filter((m) => m && m.muerta).length;
    const pregunta = (id, titulo, texto, correcta, otras) => ({
      id, tipo: 'pregunta', titulo, texto, opciones: mezclar(j, [{ ...correcta, ok: true }, ...otras]),
    });

    if (!j.regionElegida) return { id: 'region', tipo: 'region', titulo: '¡Hola! ¿Dónde está tu invernadero?', texto: 'El clima cambia todo: en el Altiplano cuidas las plantas del frío y en el oriente, del calor.' };
    if (listas) return { id: 'cosechar', tipo: 'boton', titulo: listas === 1 ? '¡Una planta está lista!' : `¡${listas} plantas están listas!`, texto: 'Coséchalas para ganar experiencia y avanzar en tu pedido.', boton: listas === 1 ? 'Cosechar' : `Cosechar las ${listas}` };
    if (muertas) return { id: 'muertas', tipo: 'boton', titulo: muertas === 1 ? 'Se murió una planta' : `Se murieron ${muertas} plantas`, texto: 'Retírala pronto: una planta muerta puede enfermar a las demás.', boton: 'Retirar' };
    if (j.plaga) return pregunta('plaga', 'Hay pulgones en las hojas', 'Chupan la savia y se multiplican rápido. ¿Qué aplicas?', opcion('tratamiento'), [
      opcion('phMenos', 'El ácido solo cambia el pH del agua. Además, quemaría las hojas.'),
      opcion('nutrientes', 'Más nutrientes no quitan a los pulgones.'),
    ]);
    if (a.nivel < 50) return pregunta('nivel', `El tanque está al ${Math.round(a.nivel)} %`, 'Las plantas bebieron y el agua se evaporó. ¿Qué haces?', opcion('agua'), [
      opcion('nutrientes', 'Con tan poca agua, las sales quedarían muy concentradas.'),
      opcion('phMas', 'Eso cambia el pH, pero las raíces igual se quedarían sin agua.'),
    ]);
    if (a.ec < r.ec[0]) return pregunta('ecBaja', `La EC está baja: ${a.ec.toFixed(1)}`, `La EC dice cuánta comida hay en el agua. Debe estar entre ${r.ec[0].toFixed(1)} y ${r.ec[1].toFixed(1)}. ¿Qué agregas?`, opcion('nutrientes'), [
      opcion('agua', 'El agua sola diluye la comida: la EC bajaría más.'),
      opcion('phMenos', 'El ácido sirve para bajar el pH, no para alimentar a la planta.'),
    ]);
    if (a.ec > r.ec[1]) return pregunta('ecAlta', `La EC está alta: ${a.ec.toFixed(1)}`, 'Hay demasiadas sales y las raíces se pueden quemar. ¿Qué haces?', opcion('agua'), [
      opcion('nutrientes', 'Eso agrega más sales: la EC subiría más.'),
      opcion('phMenos', 'El ácido baja el pH, pero no quita sales del agua.'),
    ]);
    if (a.ph > r.ph[1]) return pregunta('phAlto', `El pH está alto: ${a.ph.toFixed(1)}`, `Con el pH alto la planta no aprovecha bien la comida. Debe estar entre ${r.ph[0].toFixed(1)} y ${r.ph[1].toFixed(1)}. ¿Qué agregas?`, opcion('phMenos'), [
      opcion('phMas', 'El hidróxido de potasio sube el pH: lo empeoraría.'),
      opcion('nutrientes', 'La EC ya está bien. Para corregir el pH se usa otro producto.'),
    ]);
    if (a.ph < r.ph[0]) return pregunta('phBajo', `El pH está bajo: ${a.ph.toFixed(1)}`, `El agua está muy ácida. Debe estar entre ${r.ph[0].toFixed(1)} y ${r.ph[1].toFixed(1)}. ¿Qué agregas?`, opcion('phMas'), [
      opcion('phMenos', 'El ácido baja el pH: lo empeoraría.'),
      opcion('nutrientes', 'La EC ya está bien. Para corregir el pH se usa otro producto.'),
    ]);
    const vacias = j.macetas.filter((m) => !m).length;
    if (vacias && (!vivas.length || j.sinSembrar !== j.dia)) return { id: 'sembrar', tipo: 'sembrar', titulo: vivas.length ? `Tienes ${vacias} ${vacias === 1 ? 'maceta vacía' : 'macetas vacías'}` : 'El agua está lista: ¡a sembrar!', texto: 'Toca un cultivo y lo siembro en todas las macetas vacías.', puedeSaltar: vivas.length > 0 };

    const mejor = mejorConfiguracion(j);
    const actual = efectoClima(j);
    if (actual.dano > mejor.dano) {
      const pr = j.pronostico;
      const igual = (x, y) => ['cortinas', 'ventanas', 'manta'].every((k) => x[k] === y[k]);
      const otras = [];
      const candidatas = [{ ...j.invernadero }];
      for (const cortinas of [true, false]) for (const ventanas of [true, false]) for (const manta of [true, false]) candidatas.push({ cortinas, ventanas, manta });
      for (const c of candidatas) {
        const e = efectoClima(j, c);
        if (e.dano > mejor.dano && otras.length < 2 && !igual(c, mejor.config) && !otras.some((o) => igual(o.config, c))) {
          otras.push({ id: `clima${otras.length + 1}`, config: c, porque: describirClima(e.motivos) });
        }
      }
      return pregunta('clima', `${pr.texto}: ${pr.ext} °C afuera`, `¿Cómo dejas el invernadero ${j.fase === 'noche' ? 'esta noche' : 'hoy'}?`, { id: 'clima0', config: mejor.config }, otras);
    }
    const agua = a.temp < TEMP_IDEAL[0] ? ` El agua está fría (${Math.round(a.temp)} °C) y crecen un poco más lento: el tanque aislado ayuda.`
      : a.temp > TEMP_IDEAL[1] ? ` El agua está caliente (${Math.round(a.temp)} °C) y tiene menos oxígeno: el tanque aislado ayuda.` : '';
    return { id: 'pasar', tipo: 'pasar', titulo: j.fase === 'noche' ? 'Todo listo para la noche' : 'Todo listo por hoy', texto: actual.dano ? 'El clima está muy duro, pero esta es la mejor forma de protegerlas.' : agua ? agua.trim() : 'El agua y el invernadero están bien para tus plantas.' };
  }

  // Responde la pregunta actual. Si acierta, aplica la acción completa (todas las dosis que hagan falta).
  function responder(j, idOpcion, primerIntento = true) {
    const paso = siguientePaso(j);
    const o = (paso.opciones || []).find((x) => x.id === idOpcion);
    if (!o) return error('Esa opción ya no está disponible.');
    if (!o.ok) return { ok: true, acierto: false, mensaje: o.porque };
    let mensaje;
    if (o.config) {
      Object.assign(j.invernadero, o.config);
      mensaje = '¡Bien! Tus plantas quedan protegidas.';
    } else {
      const a = j.agua;
      const r = rangoTanque(j);
      let dosis = 0;
      const usar = () => { mensaje = usarInsumo(j, o.id).mensaje; dosis += 1; };
      usar();
      if (o.id === 'nutrientes') {
        while (a.ec < r.ec[0] + 0.2 && a.ec + DOSIS_EC * (100 / a.nivel) <= r.ec[1] && dosis < 12) usar();
        const d = dosisReal();
        mensaje = `¡Bien! La EC quedó en ${a.ec.toFixed(1)}. De verdad serían ${d.A * dosis} mL de A, ${d.B * dosis} mL de B y ${d.C * dosis} mL de C en ${LITROS} L, una por una.`;
      } else if (o.id === 'phMenos' || o.id === 'phMas') {
        const meta = (r.ph[0] + r.ph[1]) / 2;
        while ((o.id === 'phMenos' ? a.ph > meta + 0.1 : a.ph < meta - 0.3) && dosis < 20) usar();
        mensaje = `¡Bien! El pH quedó en ${a.ph.toFixed(1)}. De verdad se agrega de a gotas y se vuelve a medir.`;
      } else if (o.id === 'agua') {
        while (a.ec > r.ec[1] && dosis < 12) usar();
        mensaje = `¡Bien! Tanque lleno. El agua nueva diluye: la EC quedó en ${a.ec.toFixed(1)}.`;
      } else {
        mensaje = '¡Bien! El jabón potásico controló a los pulgones.';
      }
    }
    if (primerIntento) j.xp += 2;
    j.stats.respuestas = (j.stats.respuestas || 0) + 1;
    if (primerIntento) j.stats.aciertos = (j.stats.aciertos || 0) + 1;
    return { ok: true, acierto: true, clima: !!o.config, mensaje };
  }

  // Devuelve los logros recién desbloqueados (y los marca como obtenidos).
  function revisarLogros(j) {
    const cumple = {
      primeraCosecha: j.stats.cosechas >= 1,
      semanaPerfecta: j.racha >= 7,
      diezCosechas: j.stats.cosechas >= 10,
      coleccion: Object.keys(PLANTAS).every((c) => j.stats.cultivos[c]),
      kilo: j.stats.gramos >= 1000,
      pedidos: (j.pedidos || 0) >= 5,
      sinHeladas: (j.heladasEvitadas || 0) >= 5,
      calidad: (j.stats.mejorCalidad || 0) >= 95,
    };
    const nuevos = [];
    for (const [id, ok] of Object.entries(cumple)) {
      if (ok && !j.logros[id]) {
        j.logros[id] = j.dia;
        nuevos.push({ id, ...LOGROS[id] });
      }
    }
    return nuevos;
  }

  const api = {
    LITROS, PLANTAS, INSUMOS, MEJORAS, LOGROS, TEMP_IDEAL, NIVEL_MINIMO, REGIONES, CONFORT_AIRE,
    nuevoJuego, migrar, nivelJugador, rangoTanque, diagnostico, dosisReal,
    usarInsumo, sembrar, cosechar, retirar, nivelMejora, instalarMejora, pasarDia, revisarLogros,
    climaInvernadero, efectoClima, mejorConfiguracion, cambiarInvernadero, cambiarRegion, pasarFase,
    nuevoPedido, sembrarTodas, cosecharTodas, retirarMuertas, siguientePaso, responder,
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.EcoJuego = api;
})(this);
