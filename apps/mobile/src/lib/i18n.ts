/**
 * Minimal i18n for tech-facing screens (S25, docs/19). No heavy library:
 * locale is read off the device once per app run (no expo-localization
 * dependency — the same native-module pattern that library uses internally)
 * and `t()` is a plain function, usable from React components AND plain
 * modules that aren't React at all (offline-queue.ts, for its notify
 * labels) — there's no hook here because nothing needs to re-render on a
 * locale change: the device's language doesn't change while the app is
 * running, and this app has no in-app language switcher (yet).
 *
 * Scope (per HANDOFF "S25 Spanish for the crew"): the crew-facing surfaces
 * only — Home's "My day"/"Your pay", the job detail screen, Time
 * (timesheets), Time off, and the offline-queue banners. Office-only
 * screens (Money, Customers, Leads, Reports, Website, …) are NOT covered
 * and stay English-only for now; see HANDOFF for the explicit list of
 * what's still untranslated.
 *
 * `es` here means es-US generically (no region-dialect table) — any device
 * locale starting with "es" gets it (`es-MX`, `es-419`, plain `es`, etc.).
 *
 * Adding a string: add one entry to DICT below (a stable dot.path key, an
 * `en` value, an `es` value), then call `t('that.key')` — or `t('that.key',
 * { name: x })` for a `{name}`-style placeholder — anywhere, no import of
 * React needed.
 */
import { NativeModules, Platform } from 'react-native';

export type Locale = 'en' | 'es';

function detectDeviceLocaleTag(): string {
  try {
    if (Platform.OS === 'ios') {
      const settings = (NativeModules as { SettingsManager?: { settings?: { AppleLocale?: string; AppleLanguages?: string[] } } }).SettingsManager?.settings;
      const tag = settings?.AppleLocale ?? settings?.AppleLanguages?.[0];
      if (typeof tag === 'string' && tag) return tag;
    } else if (Platform.OS === 'android') {
      const tag = (NativeModules as { I18nManager?: { localeIdentifier?: string } }).I18nManager?.localeIdentifier;
      if (typeof tag === 'string' && tag) return tag;
    } else if (typeof Intl !== 'undefined') {
      // web
      return Intl.DateTimeFormat().resolvedOptions().locale;
    }
  } catch {
    /* fall through to the default below */
  }
  return 'en-US';
}

function normalize(tag: string): Locale {
  return tag.toLowerCase().startsWith('es') ? 'es' : 'en';
}

// Computed once per app run — see file header for why this never needs to
// be reactive. `__setLocaleForTests` is the only way it's ever overridden.
let cachedLocale: Locale | null = null;

export function getLocale(): Locale {
  if (cachedLocale === null) cachedLocale = normalize(detectDeviceLocaleTag());
  return cachedLocale;
}

/** Test-only escape hatch — never call this from app code. */
export function __setLocaleForTests(l: Locale | null): void {
  cachedLocale = l;
}

type Vars = Record<string, string | number>;

function interpolate(s: string, vars?: Vars): string {
  if (!vars) return s;
  return s.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k]) : m));
}

// ---------------------------------------------------------------- dictionary
// One entry per translated string. Grouped by the screen/module it comes
// from, in the order this file's own header lists them. A key is never
// reused across unrelated strings even if the English happens to match —
// two independent translations drifting apart later is cheaper to fix than
// a shared one that quietly meant two different things.
const DICT = {
  // ---- lib/data.ts + lib/offline-queue-runtime.ts + lib/offline-queue.ts (offline banners)
  'offline.savedOffline': { en: "Saved — you're offline. It'll send once you're back online.", es: 'Guardado — estás sin conexión. Se enviará cuando vuelvas a tener conexión.' },
  'offline.syncFailed': { en: 'Couldn\'t sync "{label}" from earlier — it needs a fresh look: {message}.', es: 'No se pudo sincronizar "{label}" de antes — necesita revisión: {message}.' },
  'offline.syncedOne': { en: 'Synced 1 update made while offline.', es: 'Se sincronizó 1 cambio hecho sin conexión.' },
  'offline.syncedMany': { en: 'Synced {n} updates made while offline.', es: 'Se sincronizaron {n} cambios hechos sin conexión.' },
  'offline.label.clockIn': { en: 'Clock in', es: 'Marcar entrada' },
  'offline.label.clockOut': { en: 'Clock out', es: 'Marcar salida' },
  'offline.label.jobStatus': { en: 'Job status update', es: 'Actualización de estado del trabajo' },
  'offline.label.checklist': { en: 'Checklist update', es: 'Actualización de la lista de tareas' },
  'offline.label.jobNotes': { en: 'Job notes', es: 'Notas del trabajo' },
  'offline.label.jobUpdate': { en: 'Job update', es: 'Actualización del trabajo' },
  'offline.label.update': { en: 'Update', es: 'Actualización' },

  // ---- app/(tabs)/jobs.tsx (job status + JobCard, shared by Home "My day")
  'jobStatus.unscheduled': { en: 'Unscheduled', es: 'Sin programar' },
  'jobStatus.scheduled': { en: 'Scheduled', es: 'Programado' },
  'jobStatus.enRoute': { en: 'En route', es: 'En camino' },
  'jobStatus.inProgress': { en: 'In progress', es: 'En curso' },
  'jobStatus.completed': { en: 'Completed', es: 'Completado' },
  'jobStatus.invoiced': { en: 'Invoiced', es: 'Facturado' },
  'jobStatus.paid': { en: 'Paid', es: 'Pagado' },
  'jobCard.openJob': { en: 'Open job {title}', es: 'Abrir trabajo {title}' },
  'jobCard.noOneAssigned': { en: 'no one assigned', es: 'nadie asignado' },
  'dayLabel.needsSlot': { en: 'Needs a slot', es: 'Necesita horario' },
  'dayLabel.today': { en: 'Today', es: 'Hoy' },
  'dayLabel.tomorrow': { en: 'Tomorrow', es: 'Mañana' },

  // ---- app/(tabs)/home.tsx ("My day" + "Your pay" + Account, tech-visible parts)
  'home.hi': { en: 'Hi, {name}', es: 'Hola, {name}' },
  'home.welcome': { en: 'Welcome', es: 'Bienvenido' },
  'home.myDay': { en: 'My day · {n} job{s}', es: 'Mi día · {n} trabajo{s}' },
  'home.loadingDay': { en: 'Loading your day…', es: 'Cargando tu día…' },
  'home.nothingToday': { en: 'Nothing on your board today. Dispatch will assign you from the office.', es: 'No tienes nada asignado hoy. La oficina te asignará trabajo.' },
  'home.yourPay': { en: 'Your pay', es: 'Tu pago' },
  'home.earned': { en: 'Earned', es: 'Ganado' },
  'home.earnedSub': { en: 'clocked labor on paid jobs', es: 'horas trabajadas en trabajos pagados' },
  'home.availableToCashOut': { en: 'Available to cash out', es: 'Disponible para retirar' },
  'home.alreadyPaidOut': { en: '{amount} already paid out', es: '{amount} ya retirado' },
  'home.cashOut': { en: 'Cash out', es: 'Retirar' },
  'home.cashOutPlaceholder': { en: 'Up to {amount} — blank = all of it', es: 'Hasta {amount} — vacío = todo' },
  'home.sending': { en: 'Sending…', es: 'Enviando…' },
  'home.requestCashOut': { en: 'Request cash-out', es: 'Solicitar retiro' },
  'home.neverMind': { en: 'Never mind', es: 'Cancelar' },
  'home.recentRequests': { en: 'Recent requests', es: 'Solicitudes recientes' },
  'home.cashOutAmountA11y': { en: 'Cash-out amount', es: 'Monto a retirar' },
  'home.cashOutRequested': { en: 'Cash-out requested — ${amount} is with your owner for approval.', es: 'Retiro solicitado — ${amount} está pendiente de aprobación del dueño.' },
  'home.crewPay': { en: 'Crew pay: {split} · {closeRule}', es: 'Pago del equipo: {split} · {closeRule}' },
  'home.splitHours': { en: 'split by hours worked', es: 'dividido por horas trabajadas' },
  'home.splitEqual': { en: 'split evenly', es: 'dividido por igual' },
  'home.splitRole': { en: 'lead gets a double share', es: 'el líder recibe doble parte' },
  'home.closeAnyone': { en: 'anyone on the crew can close a job', es: 'cualquiera del equipo puede cerrar un trabajo' },
  'home.closeLeadOnly': { en: 'only the lead closes jobs', es: 'solo el líder cierra los trabajos' },
  'home.signOut': { en: 'Sign out', es: 'Cerrar sesión' },
  'home.account': { en: 'Account', es: 'Cuenta' },

  // ---- app/(tabs)/timesheets.tsx ("Time")
  'timesheets.thisWeek': { en: 'this week', es: 'esta semana' },
  'timesheets.allTime': { en: 'all time on the board', es: 'total registrado' },
  'timesheets.shifts': { en: 'Shifts · {n}', es: 'Turnos · {n}' },
  'timesheets.loading': { en: 'Loading your hours…', es: 'Cargando tus horas…' },
  'timesheets.empty': { en: "No clocked shifts yet — clock in from a job you're on, and it shows up here.", es: 'Aún no hay turnos registrados — marca entrada desde un trabajo asignado y aparecerá aquí.' },
  'timesheets.onTheClock': { en: 'on the clock', es: 'en turno' },

  // ---- app/(tabs)/time-off.tsx ("Time off")
  'timeOff.markYourself': { en: 'Mark yourself out', es: 'Marca tus días libres' },
  'timeOff.markSomeone': { en: 'Mark someone out', es: 'Marca a alguien como ausente' },
  'timeOff.you': { en: '{name} (you)', es: '{name} (tú)' },
  'timeOff.timeOffFor': { en: 'Time off for {name}', es: 'Días libres de {name}' },
  'timeOff.tomorrow': { en: 'Tomorrow', es: 'Mañana' },
  'timeOff.next3Days': { en: 'Next 3 days', es: 'Próximos 3 días' },
  'timeOff.nextWeek': { en: 'Next week', es: 'Próxima semana' },
  'timeOff.firstDayOut': { en: 'First day out', es: 'Primer día ausente' },
  'timeOff.lastDayOut': { en: 'Last day out', es: 'Último día ausente' },
  'timeOff.reasonLabel': { en: 'Reason (optional — only the office sees it)', es: 'Motivo (opcional — solo lo ve la oficina)' },
  'timeOff.reasonPlaceholder': { en: 'Vacation, doctor, training…', es: 'Vacaciones, médico, capacitación…' },
  'timeOff.reasonA11y': { en: 'Reason', es: 'Motivo' },
  'timeOff.lastBeforeFirst': { en: 'The last day is before the first.', es: 'El último día es antes del primero.' },
  'timeOff.pickTodayOrLater': { en: 'Pick today or later.', es: 'Elige hoy o una fecha posterior.' },
  'timeOff.saving': { en: 'Saving…', es: 'Guardando…' },
  'timeOff.markOutRange': { en: 'Mark out {range}', es: 'Marcar ausente {range}' },
  'timeOff.markOut': { en: 'Mark out', es: 'Marcar ausente' },
  'timeOff.comingUp': { en: 'Coming up · {n}', es: 'Próximos · {n}' },
  'timeOff.loading': { en: 'Loading time off…', es: 'Cargando días libres…' },
  'timeOff.emptyTech': { en: "You're not marked out any upcoming days.", es: 'No tienes días libres próximos marcados.' },
  'timeOff.emptyStaff': { en: 'Nobody is marked out. Add a block above — dispatch and the week planner work around it.', es: 'Nadie tiene días libres marcados. Agrega uno arriba — la asignación y el planificador semanal lo tendrán en cuenta.' },
  'timeOff.reasonFallback': { en: 'Time off', es: 'Día libre' },
  'timeOff.remove': { en: 'Remove', es: 'Quitar' },
  'timeOff.markedOutYou': { en: "You're marked out {range} — nobody gets booked into it.", es: 'Quedaste marcado ausente {range} — nadie será asignado en esos días.' },
  'timeOff.markedOutOther': { en: '{name} is marked out {range} — nobody gets booked into it.', es: '{name} quedó marcado ausente {range} — nadie será asignado en esos días.' },
  'timeOff.removed': { en: 'Time off removed — they can be booked those days again.', es: 'Día libre eliminado — ya se puede asignar trabajo esos días.' },
  'timeOff.teammate': { en: 'Teammate', es: 'Compañero' },

  // ---- app/job/[id].tsx (job detail screen)
  'job.notFound': { en: 'Job not found (or not in your company).', es: 'Trabajo no encontrado (o no pertenece a tu empresa).' },
  'job.loading': { en: 'Loading job…', es: 'Cargando trabajo…' },
  'job.unscheduled': { en: 'unscheduled', es: 'sin programar' },
  'job.working': { en: 'Working…', es: 'Procesando…' },
  'job.next.headOut': { en: 'Head out (en route)', es: 'Salir (en camino)' },
  'job.next.arrived': { en: 'Arrived — start work', es: 'Llegué — comenzar trabajo' },
  'job.next.close': { en: 'Close the job', es: 'Cerrar el trabajo' },
  'job.statusUpdated': { en: 'Status updated: {status}.', es: 'Estado actualizado: {status}.' },
  'job.closedDraftingInvoice': { en: 'Job closed. The assistant is drafting the invoice — it will wait for your OK in the Agent tab.', es: 'Trabajo cerrado. El asistente está preparando la factura — esperará tu aprobación en la pestaña del Agente.' },
  'job.pickSlotHint': { en: 'Pick a day & time below to put it on the board.', es: 'Elige un día y hora abajo para agendarlo.' },
  'job.draftInvoice': { en: 'Draft the invoice', es: 'Preparar la factura' },
  'job.invoiceDrafted': { en: 'Invoice drafted from the logged work — review and send it.', es: 'Factura preparada con el trabajo registrado — revísala y envíala.' },
  'job.freshVisitLink': { en: 'Get a fresh visit-summary link', es: 'Obtener un nuevo enlace del resumen de visita' },
  'job.visitSummaryLink': { en: "Customer's visit summary", es: 'Resumen de visita del cliente' },
  'job.visitLinkHint': { en: 'What was done, the receipts and a pay link — the page your customer sees (texted automatically when the job closed): {url}', es: 'Lo que se hizo, los recibos y un enlace de pago — la página que ve tu cliente (enviada por mensaje de texto automáticamente al cerrar el trabajo): {url}' },
  'job.visitLinkError': { en: 'Could not create the link', es: 'No se pudo crear el enlace' },
  'job.openCustomer': { en: 'Open customer', es: 'Ver cliente' },
  'job.gettingThere': { en: 'Getting there', es: 'Cómo llegar' },
  'job.accessNotes': { en: 'Access notes', es: 'Notas de acceso' },
  'job.accessNotesA11y': { en: 'Access notes: {notes}', es: 'Notas de acceso: {notes}' },
  'job.directions': { en: '{address} · Directions', es: '{address} · Cómo llegar' },
  'job.directionsA11y': { en: 'Directions to {address}', es: 'Cómo llegar a {address}' },
  'job.call': { en: 'Call {name}', es: 'Llamar a {name}' },
  'job.callA11y': { en: 'Call {name}', es: 'Llamar a {name}' },
  'job.text': { en: 'Text', es: 'Enviar mensaje' },
  'job.textA11y': { en: 'Text {name}', es: 'Enviar mensaje a {name}' },
  'job.scopeOfWork': { en: 'Scope of work', es: 'Alcance del trabajo' },
  'job.awaitingOk': { en: '  · awaiting customer OK', es: '  · esperando aprobación del cliente' },
  'job.declinedNotBilled': { en: '  · declined — not billed', es: '  · rechazado — no se cobra' },
  'job.addedWork': { en: 'Added work (customer OK first)', es: 'Trabajo adicional (requiere aprobación del cliente)' },
  'job.addedWorkHelper': { en: 'Found something mid-job? Describe it and the customer gets a text with an Approve button — it only reaches the invoice if they say yes.', es: '¿Encontraste algo durante el trabajo? Descríbelo y el cliente recibirá un mensaje con un botón para aprobar — solo se factura si dice que sí.' },
  'job.addedWorkPlaceholder': { en: 'e.g. Expansion valve replacement', es: 'ej. Cambio de válvula de expansión' },
  'job.addedWorkDescA11y': { en: 'Added work description', es: 'Descripción del trabajo adicional' },
  'job.addedWorkPriceA11y': { en: 'Added work price', es: 'Precio del trabajo adicional' },
  'job.askCustomerOk': { en: 'Ask the customer to OK it', es: 'Pedir aprobación al cliente' },
  'job.changeSent': { en: "Sent — they'll get a text with an Approve button. It only bills if they OK it.", es: 'Enviado — recibirán un mensaje con un botón para aprobar. Solo se factura si lo aprueban.' },
  'job.changeAddedNoLink': { en: 'Added as pending — could not mint the link; try again from a better connection.', es: 'Agregado como pendiente — no se pudo crear el enlace; intenta de nuevo con mejor conexión.' },
  'job.expensesOnJob': { en: 'Expenses on this job', es: 'Gastos de este trabajo' },
  'job.expensesHelper': { en: 'Permits, dump fees, supply runs — logged straight to the books so "what this job made" stays honest.', es: 'Permisos, cuotas de vertedero, compras de materiales — se registran directo en las cuentas para que la ganancia real del trabajo sea exacta.' },
  'job.expensePlaceholder': { en: 'e.g. Dump fee', es: 'ej. Cuota de vertedero' },
  'job.expenseDescA11y': { en: 'Expense description', es: 'Descripción del gasto' },
  'job.expenseAmountA11y': { en: 'Expense amount', es: 'Monto del gasto' },
  'job.logExpense': { en: 'Log expense', es: 'Registrar gasto' },
  'job.whatJobMade': { en: 'What this job made', es: 'Ganancia de este trabajo' },
  'job.price': { en: 'Price', es: 'Precio' },
  'job.laborHours': { en: 'Labor ({hours} h clocked)', es: 'Mano de obra ({hours} h registradas)' },
  'job.expenses': { en: 'Expenses', es: 'Gastos' },
  'job.profit': { en: 'Profit{margin}', es: 'Ganancia{margin}' },
  'job.softNumberWarn': { en: 'Soft number: {names} clocked time but has no hourly cost set — add it under Team.', es: 'Cifra aproximada: {names} registró horas pero no tiene tarifa por hora — agrégala en Equipo.' },
  'job.checklist': { en: 'Checklist', es: 'Lista de tareas' },
  'job.noChecklistYet': { en: 'No checklist yet — add the steps below.', es: 'Aún no hay lista de tareas — agrega los pasos abajo.' },
  'job.addStepPlaceholder': { en: 'Add a step…', es: 'Agregar un paso…' },
  'job.newStepA11y': { en: 'New checklist step', es: 'Nuevo paso de la lista' },
  'job.add': { en: 'Add', es: 'Agregar' },
  'job.notes': { en: 'Notes', es: 'Notas' },
  'job.noNotesYet': { en: 'Nothing yet — gate codes, parking, what the customer said.', es: 'Nada todavía — códigos de acceso, estacionamiento, lo que dijo el cliente.' },
  'job.editNotes': { en: 'Edit notes', es: 'Editar notas' },
  'job.addNotes': { en: 'Add notes', es: 'Agregar notas' },
  'job.notesPlaceholder': { en: 'Notes for whoever works this job…', es: 'Notas para quien trabaje en esto…' },
  'job.notesA11y': { en: 'Job notes', es: 'Notas del trabajo' },
  'job.saveNotes': { en: 'Save notes', es: 'Guardar notas' },
  'job.saving': { en: 'Saving…', es: 'Guardando…' },
  'job.cancel': { en: 'Cancel', es: 'Cancelar' },
  'job.crewOnVisit': { en: 'Crew on this visit', es: 'Equipo en esta visita' },
  'job.noOneAssignedYet': { en: 'No one assigned yet.', es: 'Nadie asignado todavía.' },
  'job.lead': { en: 'Lead', es: 'Líder' },
  'job.member': { en: 'Member', es: 'Miembro' },
  'job.clockedOut': { en: 'clocked out', es: 'salida registrada' },
  'job.onTheClock': { en: 'on the clock', es: 'en turno' },
  'job.notClockedIn': { en: 'not clocked in', es: 'sin entrada registrada' },
  'job.clockOut': { en: 'Clock out', es: 'Marcar salida' },
  'job.clockIn': { en: 'Clock in', es: 'Marcar entrada' },
  'job.photos': { en: 'Photos', es: 'Fotos' },
  'job.photosHelper': { en: 'Before/after shots — proof of work, and what a customer sees on their visit summary once you mark one "Show to customer".', es: 'Fotos de antes/después — prueba del trabajo, y lo que verá el cliente en su resumen de visita cuando marques una como "Mostrar al cliente".' },
  'job.permissionNeeded': { en: 'Permission needed — allow it in Settings to add a photo.', es: 'Se necesita permiso — actívalo en Ajustes para agregar una foto.' },
  'job.uploading': { en: 'Uploading…', es: 'Subiendo…' },
  'job.takePhoto': { en: 'Take photo', es: 'Tomar foto' },
  'job.choosePhoto': { en: 'Choose photo', es: 'Elegir foto' },
  'job.noPhotosYet': { en: 'No photos yet.', es: 'Aún no hay fotos.' },
  'job.customerCanSee': { en: 'Customer can see this', es: 'El cliente puede ver esto' },
  'job.hideFromCustomer': { en: 'Hide from customer', es: 'Ocultar al cliente' },
  'job.showToCustomer': { en: 'Show to customer', es: 'Mostrar al cliente' },
  'job.remove': { en: 'Remove', es: 'Quitar' },
  'job.storageOff': { en: "Photo storage isn't switched on yet.", es: 'El almacenamiento de fotos aún no está activado.' },
  'job.uploadFailed': { en: 'Upload failed — check your connection and try again.', es: 'Error al subir — revisa tu conexión e intenta de nuevo.' },
  'job.couldNotSavePhoto': { en: 'Could not save the photo.', es: 'No se pudo guardar la foto.' },
  'job.couldNotUploadPhoto': { en: 'Could not upload the photo.', es: 'No se pudo subir la foto.' },
  'job.dispatchPickTime': { en: 'Dispatch — pick a day & time', es: 'Asignación — elegir día y hora' },
  'job.previousDay': { en: 'Previous day', es: 'Día anterior' },
  'job.nextDay': { en: 'Next day', es: 'Día siguiente' },
  'job.confirmAt': { en: '{name} at {day}, {slot}?', es: '¿{name} el {day}, {slot}?' },
  'job.thisPerson': { en: 'This person', es: 'Esta persona' },
  'job.doubleBookWarn': { en: '⚠ Already has "{title}" that overlaps this time — confirming will double-book them.', es: '⚠ Ya tiene "{title}" que se cruza con este horario — confirmar los asignará doble.' },
  'job.doubleBookAnyway': { en: 'Double-book anyway', es: 'Asignar doble de todos modos' },
  'job.confirm': { en: 'Confirm', es: 'Confirmar' },
  'job.movedTo': { en: 'Moved to {day}, {slot}.', es: 'Movido al {day}, {slot}.' },
  'job.nowOnJob': { en: '{name} is on this job — {day}, {slot}.', es: '{name} está en este trabajo — {day}, {slot}.' },
  'job.them': { en: 'them', es: 'ellos' },
} as const satisfies Record<string, { en: string; es: string }>;

export type TKey = keyof typeof DICT;

export function t(key: TKey, vars?: Vars): string {
  const entry = DICT[key];
  const locale = getLocale();
  return interpolate(locale === 'es' ? entry.es : entry.en, vars);
}
