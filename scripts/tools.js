const STORAGE_KEYS = {
  PROFILE: 'dekhosuno_profile',
  MEMORY: 'dekhosuno_memory',
  THEME: 'dekhosuno_theme'
};

export const DEFAULT_PROFILE = {
  onboarded: false,
  languageCode: 'hi',
  languageName: 'Hindi',
  aiName: 'DekhoSuno',
  userName: '',
  ageGroup: '60+',
  city: '',
  style: 'warm',
  helpNeeds: ['medicines', 'kahaan_rakha']
};

export function getProfile() {
  try {
    const raw = localStorage.getItem(STORAGE_KEYS.PROFILE);
    return raw ? { ...DEFAULT_PROFILE, ...JSON.parse(raw) } : { ...DEFAULT_PROFILE };
  } catch {
    return { ...DEFAULT_PROFILE };
  }
}

export function saveProfile(updates) {
  const next = { ...getProfile(), ...updates };
  localStorage.setItem(STORAGE_KEYS.PROFILE, JSON.stringify(next));
  return next;
}

export function getMemoryStore() {
  try {
    const raw = localStorage.getItem(STORAGE_KEYS.MEMORY);
    const parsed = raw ? JSON.parse(raw) : {};
    return {
      kahaan_rakha: parsed.kahaan_rakha || {},
      prescriptions: parsed.prescriptions || {}
    };
  } catch {
    return { kahaan_rakha: {}, prescriptions: {} };
  }
}

export function saveMemoryStore(store) {
  localStorage.setItem(STORAGE_KEYS.MEMORY, JSON.stringify(store));
}

export function clearAllLocalData() {
  localStorage.removeItem(STORAGE_KEYS.PROFILE);
  localStorage.removeItem(STORAGE_KEYS.MEMORY);
}

/**
 * Executes client-side Progressive Disclosure & Hardware tools requested by the LLM.
 * @param {string} name Tool function name
 * @param {object} args Tool arguments
 * @param {object} hooks UI & Hardware callbacks ({ onRenameAI, onActivateCamera, onMemoryUpdated })
 */
export async function executeClientTool(name, args = {}, hooks = {}) {
  switch (name) {
    case 'inspect_system_capabilities': {
      const profile = getProfile();
      const mem = getMemoryStore();
      return {
        assistant_name: profile.aiName,
        user_name: profile.userName || 'Not set',
        language: profile.languageName,
        available_tools: [
          'list_saved_items',
          'get_full_item_details',
          'set_assistant_name',
          'activate_camera',
          'save_kahaan_rakha',
          'trigger_family_relay',
          'browser_search (server)',
          'code_interpreter (server)'
        ],
        hardware: {
          camera_supported: Boolean(navigator.mediaDevices?.getUserMedia),
          mic_supported: Boolean(navigator.mediaDevices?.getUserMedia),
          gps_supported: Boolean(navigator.geolocation),
          online: navigator.onLine
        },
        memory_counts: {
          kahaan_rakha: Object.keys(mem.kahaan_rakha).length,
          prescriptions: Object.keys(mem.prescriptions).length
        }
      };
    }

    case 'list_saved_items': {
      const category = (args.category || 'kahaan_rakha').toLowerCase();
      const mem = getMemoryStore();

      if (category === 'all') {
        return {
          kahaan_rakha: Object.entries(mem.kahaan_rakha).map(([k, v]) => ({
            key: k,
            saved_at: v.saved_at || 'Earlier'
          })),
          prescriptions: Object.entries(mem.prescriptions).map(([k, v]) => ({
            key: k,
            saved_at: v.saved_at || 'Earlier'
          }))
        };
      }

      const bucket = mem[category] || mem.kahaan_rakha;
      const items = Object.entries(bucket).map(([k, v]) => ({
        key: k,
        saved_at: v.saved_at || 'Earlier'
      }));

      return {
        category,
        count: items.length,
        items
      };
    }

    case 'get_full_item_details': {
      const category = (args.category || 'kahaan_rakha').toLowerCase();
      const itemKey = (args.item_key || '').trim();
      const mem = getMemoryStore();
      const bucket = mem[category] || mem.kahaan_rakha;

      if (bucket[itemKey]) {
        return { found: true, category, item_key: itemKey, data: bucket[itemKey] };
      }

      const fuzzyKey = Object.keys(bucket).find(
        (k) => k.toLowerCase() === itemKey.toLowerCase() || k.toLowerCase().includes(itemKey.toLowerCase())
      );

      if (fuzzyKey) {
        return { found: true, category, item_key: fuzzyKey, data: bucket[fuzzyKey] };
      }

      return {
        found: false,
        message: `No entry found for "${itemKey}". Available keys: ${Object.keys(bucket).join(', ') || 'none'}`
      };
    }

    case 'set_assistant_name': {
      const cleanName = (args.custom_name || '').trim().slice(0, 24);
      if (!cleanName) {
        return { success: false, error: 'Empty name provided' };
      }
      saveProfile({ aiName: cleanName });
      if (typeof hooks.onRenameAI === 'function') {
        hooks.onRenameAI(cleanName);
      }
      return { success: true, new_assistant_name: cleanName };
    }

    case 'save_kahaan_rakha': {
      const rawKey = (args.item_name || 'item').trim().toLowerCase().replace(/\s+/g, '_');
      const locationNote = (args.location_note || '').trim();
      const mem = getMemoryStore();

      mem.kahaan_rakha[rawKey] = {
        item: args.item_name || rawKey,
        location: locationNote,
        saved_at: new Date().toLocaleString('en-IN', {
          day: 'numeric',
          month: 'short',
          hour: '2-digit',
          minute: '2-digit'
        })
      };

      saveMemoryStore(mem);
      if (typeof hooks.onMemoryUpdated === 'function') {
        hooks.onMemoryUpdated();
      }
      return { success: true, saved_key: rawKey, location: locationNote };
    }

    case 'activate_camera': {
      const mode = args.mode || 'ocr_document';
      const autoOff = Number(args.auto_off_seconds) || 8;
      if (typeof hooks.onActivateCamera === 'function') {
        const scanResult = await hooks.onActivateCamera(mode, autoOff);
        return scanResult;
      }
      return { success: false, error: 'Camera handler unavailable' };
    }

    case 'trigger_family_relay': {
      const reason = args.reason || 'Need assistance';
      const includeGps = args.include_gps !== false;
      let mapsLink = '';

      if (includeGps && navigator.geolocation) {
        try {
          const pos = await new Promise((resolve, reject) =>
            navigator.geolocation.getCurrentPosition(resolve, reject, { timeout: 4000 })
          );
          mapsLink = ` https://maps.google.com/?q=${pos.coords.latitude},${pos.coords.longitude}`;
        } catch {
          mapsLink = '';
        }
      }

      const profile = getProfile();
      const text = encodeURIComponent(
        `[${profile.aiName} Alert] ${profile.userName || 'Family member'} needs help: ${reason}${mapsLink}`
      );
      const whatsappUrl = `https://wa.me/?text=${text}`;

      return {
        success: true,
        prepared_message: decodeURIComponent(text),
        whatsapp_share_url: whatsappUrl,
        note: 'Share link prepared safely for user tap confirmation.'
      };
    }

    default:
      return { error: `Unknown tool: ${name}` };
  }
}
