/* Instellingen voor online opslag (Supabase).
   Leeg = alles wordt alleen in deze browser bewaard.
   Alleen de publieke anon-sleutel hoort hier. Nooit de service_role-sleutel. */
window.OMNI_CONFIG = {
  supabaseUrl: 'https://uefowcpesdyoydznxezo.supabase.co',
  supabaseAnonKey: 'sb_publishable_mzPPGwMR5-6dzt1sNnvt6Q_9SNCfX_h', // publieke sleutel (voor de front-end)
  loginMethods: ['email'], // welke inlogknoppen zichtbaar zijn (Google later)
};
