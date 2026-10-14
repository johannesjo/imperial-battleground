// src/ui/turn-alerts.ts
// Turn alert controls: a one-time offer the first time the player waits on an online opponent, and
// the options menu toggle. Both stay hidden where alerts can't work (browsers, older Android apps).
import { declineTurnAlerts, disableTurnAlerts, enableTurnAlerts, openTurnAlertSettings, setupTurnAlerts, turnAlertsOffer, turnAlertsState, type OpenedAlert } from '../turn-alerts';

const dialog = document.getElementById('alerts-dialog') as HTMLDialogElement;
const toggle = document.getElementById('turn-alerts') as HTMLButtonElement;
const BLOCKED = 'Notifications are off for Imperial Battleground. Open Android settings to allow them?';

export function setupTurnAlertControls(onOpened: (alert: OpenedAlert) => void, onReceived: (alert: OpenedAlert) => void) {
  toggle.onclick = async () => {
    toggle.disabled = true;
    try {
      if (await turnAlertsState() === 'on') await disableTurnAlerts();
      else await turnOn();
    } finally {
      toggle.disabled = false;
      await syncToggle();
    }
  };
  document.getElementById('alerts-enable')!.onclick = async () => {
    dialog.close();
    await turnOn();
    await syncToggle();
  };
  document.getElementById('alerts-later')!.onclick = () => { declineTurnAlerts(); dialog.close(); };
  document.addEventListener('visibilitychange', () => { if (!document.hidden) void syncToggle(); });
  void setupTurnAlerts(onOpened, onReceived).then(syncToggle);
}

/** Asks Android; if the app's notifications are blocked there, offers its settings. */
async function turnOn() {
  if (await enableTurnAlerts() === 'blocked' && window.confirm(BLOCKED)) await openTurnAlertSettings();
}

/** "On" only while alerts will actually arrive: turned on and allowed by Android. */
async function syncToggle() {
  const state = await turnAlertsState();
  toggle.hidden = state === 'unavailable';
  toggle.textContent = state === 'on' ? 'Turn alerts on' : 'Turn alerts off';
  toggle.setAttribute('aria-pressed', String(state === 'on'));
}

let offer: 'unchecked' | 'checking' | 'done' = 'unchecked';
/** The player is waiting on an online opponent: the moment alerts make sense. Asks once per start,
 *  and never again after an answer. Not over another dialog, such as the invite link. */
export function offerTurnAlerts() {
  if (offer !== 'unchecked' || document.querySelector('dialog[open]')) return;
  offer = 'checking';
  void turnAlertsOffer().then(wanted => {
    // A dialog opened meanwhile: try again at the next chance.
    if (wanted && document.querySelector('dialog[open]')) { offer = 'unchecked'; return; }
    offer = 'done';
    if (!wanted) return;
    dialog.showModal();
    document.getElementById('alerts-title')!.focus({ preventScroll: true });
  });
}
