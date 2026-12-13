// TauriTavern applies registered native themes again when its active chat changes.
// CW appearance must not pretend to be an entry in the host's private theme table.
const variables = {
  main_text_color: '--SmartThemeBodyColor', italics_text_color: '--SmartThemeEmColor',
  underline_text_color: '--SmartThemeUnderlineColor', quote_text_color: '--cw-chat-quote-color',
  blur_tint_color: '--SmartThemeBlurTintColor', chat_tint_color: '--SmartThemeChatTintColor',
  user_mes_blur_tint_color: '--SmartThemeUserMesBlurTintColor', bot_mes_blur_tint_color: '--SmartThemeBotMesBlurTintColor',
  shadow_color: '--SmartThemeShadowColor', border_color: '--SmartThemeBorderColor',
};
export function isTauriThemeHost(win) {
  return Boolean(win.__TAURITAVERN__ || win.__TAURI_INTERNALS__
    || win.location?.hostname === 'tauri.localhost' || win.location?.protocol === 'tauri:');
}

// Luker proxies power_user.custom_css via a setter that writes back to the active
// theme JSON on disk. Writing CW's theme values directly would overwrite the user's
// theme file, so use the non-destructive overlay mode on such hosts as well.
export function hasProxiedCustomCssThemeHost(settings) {
  if (!settings || typeof settings !== 'object') return false;
  return typeof Object.getOwnPropertyDescriptor(settings, 'custom_css')?.set === 'function';
}

export function createTauriThemeOverlay(doc) {
  let sheet, style, activeCss;
  return {
    apply(css, colors) {
      if (!sheet?.isConnected) {
        sheet = doc.createElement('style');
        sheet.id = 'claude-tauri-theme-overlay';
        doc.head.append(sheet);
        activeCss = null;
      }
      if (activeCss !== css) {
        sheet.textContent = css + '\n:root {}';
        const rules = sheet.sheet?.cssRules;
        style = rules?.[rules.length - 1]?.style;
        activeCss = css;
      }
      if (!style) return false;
      for (const [key, variable] of Object.entries(variables)) {
        const value = colors[key];
        if (typeof value !== 'string' || !value) { style.removeProperty(variable); continue; }
        // CSSOM treats each value as data. Never concatenate stored colors into CSS source.
        if (style.getPropertyValue(variable) !== value) style.setProperty(variable, value, 'important');
      }
      return true;
    },
    destroy() {
      sheet?.remove();
      sheet = style = null;
      activeCss = null;
    },
  };
}
