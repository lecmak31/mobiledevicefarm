/**
 * Translations of server error codes (`{ error, code, params }` responses).
 *
 * The server's `error` is a finished sentence in one language, so showing it
 * verbatim put Polish in the English UI and vice versa. `{param}` placeholders
 * are filled from the response's `params`. A code missing here falls back to
 * the server's `error` text.
 */
export interface ServerErrorText {
  en: string;
  pl: string;
}

export const SERVER_ERRORS: Record<string, ServerErrorText> = {
  // Authentication and accounts
  auth_required: { en: 'Authentication required', pl: 'Wymagane zalogowanie' },
  invalid_token: { en: 'Invalid or expired token', pl: 'Nieprawidłowy lub wygasły token' },
  no_refresh_token: { en: 'Session expired, please sign in again', pl: 'Sesja wygasła — zaloguj się ponownie' },
  invalid_refresh_token: { en: 'Session expired, please sign in again', pl: 'Sesja wygasła — zaloguj się ponownie' },
  session_expired: { en: 'Session expired, please sign in again', pl: 'Sesja wygasła — zaloguj się ponownie' },
  password_changed: { en: 'Session expired, please sign in again', pl: 'Sesja wygasła — zaloguj się ponownie' },
  password_change_required: {
    en: 'You need to change your password before continuing',
    pl: 'Zmiana hasła jest wymagana przed dalszą pracą',
  },
  account_unavailable: { en: 'The account does not exist or is deactivated', pl: 'Konto nie istnieje albo jest dezaktywowane' },
  validation_failed: { en: 'Some fields are invalid', pl: 'Niektóre pola są nieprawidłowe' },
  email_taken: { en: 'An account with this email already exists', pl: 'Konto z tym adresem e-mail już istnieje' },
  name_taken: { en: 'This name is already taken', pl: 'Ta nazwa jest już zajęta' },
  invalid_credentials: { en: 'Invalid login or password', pl: 'Nieprawidłowy login lub hasło' },
  external_auth_account: {
    en: 'This account uses external authentication (LDAP/OAuth)',
    pl: 'To konto używa zewnętrznego uwierzytelniania (LDAP/OAuth)',
  },
  account_deactivated: { en: 'This account is deactivated', pl: 'To konto jest dezaktywowane' },
  unknown_role: { en: 'Unknown role', pl: 'Nieznana rola' },
  signup_disabled: {
    en: 'Account sign-up is disabled — ask the farm administrator',
    pl: 'Zakładanie kont jest wyłączone — poproś administratora farmy',
  },
  user_not_found: { en: 'User not found', pl: 'Nie znaleziono użytkownika' },
  password_change_unavailable: {
    en: 'The password cannot be changed for this account',
    pl: 'Nie można zmienić hasła dla tego konta',
  },
  wrong_current_password: { en: 'The current password is incorrect', pl: 'Obecne hasło jest nieprawidłowe' },
  password_unchanged: {
    en: 'The new password must differ from the current one',
    pl: 'Nowe hasło musi różnić się od obecnego',
  },
  password_empty: { en: 'The password is empty', pl: 'Hasło jest puste' },
  password_too_short: {
    en: 'The password must be at least {minLength} characters long',
    pl: 'Hasło musi mieć co najmniej {minLength} znaków',
  },
  password_too_common: { en: 'The password is too obvious', pl: 'Hasło jest zbyt oczywiste' },
  invalid_reset_code: { en: 'Invalid login or reset code', pl: 'Nieprawidłowy login lub kod resetu' },
  own_password_via_change_screen: {
    en: 'Change your own password on the password change screen',
    pl: 'Własne hasło zmienia się na ekranie zmiany hasła',
  },
  cannot_delete_self: { en: 'You cannot delete your own account', pl: 'Nie można usunąć własnego konta' },
  invalid_url: {
    en: 'Not a valid address',
    pl: 'To nie jest poprawny adres',
  },
  url_scheme_blocked: {
    en: 'This kind of address cannot be opened on the phone',
    pl: 'Takiego adresu nie da się otworzyć na telefonie',
  },
  url_not_handled: {
    en: 'No app on the phone can open this address',
    pl: 'Żadna aplikacja na telefonie nie otworzy tego adresu',
  },
  ax_nav_failed: {
    en: 'The phone did not answer the accessibility navigation — try again',
    pl: 'Telefon nie odpowiedział na nawigację po elementach — spróbuj ponownie',
  },
  ui_tree_unavailable: {
    en: 'The phone did not hand over its screen tree — try again in a moment',
    pl: 'Telefon nie oddał drzewa ekranu — spróbuj za chwilę',
  },
  super_admin_protected: {
    en: 'Only a super-admin can manage a super-admin account',
    pl: 'Konto super-admina może zmieniać tylko super-admin',
  },
  role_not_allowed: {
    en: 'Only a super-admin can grant the super-admin role',
    pl: 'Rolę super-admin może nadać tylko super-admin',
  },
  user_holds_device: {
    en: 'This account is holding a device — release it first',
    pl: 'To konto trzyma urządzenie — najpierw je zwolnij',
  },

  // Bookings
  invalid_date_param: { en: 'Invalid date in parameter {name}', pl: 'Nieprawidłowa data w parametrze {name}' },
  booking_fields_required: { en: 'serial, startsAt and endsAt are required', pl: 'serial, startsAt i endsAt są wymagane' },
  invalid_date_format: { en: 'Invalid date format', pl: 'Nieprawidłowy format daty' },
  booking_end_before_start: {
    en: 'The booking must end after it starts',
    pl: 'Koniec rezerwacji musi być po jej początku',
  },
  booking_in_past: { en: 'You cannot book a slot in the past', pl: 'Nie można rezerwować terminu w przeszłości' },
  booking_too_long: {
    en: 'A booking cannot be longer than {maxHours} h',
    pl: 'Rezerwacja nie może być dłuższa niż {maxHours} h',
  },
  booking_conflict: {
    en: 'The device is already booked in this time window',
    pl: 'Urządzenie jest już zarezerwowane w tym oknie',
  },
  series_fields_required: {
    en: 'serial, startsAt, endsAt, until and pattern are required',
    pl: 'serial, startsAt, endsAt, until i pattern są wymagane',
  },
  unknown_recurrence_pattern: {
    en: 'Unknown recurrence pattern. Allowed: {allowed}',
    pl: 'Nieznany wzorzec powtarzania. Dozwolone: {allowed}',
  },
  series_end_before_start: { en: 'The series must end after it starts', pl: 'Koniec serii musi być po jej początku' },
  series_all_conflict: {
    en: 'Every slot in the series conflicts with existing bookings',
    pl: 'Wszystkie terminy serii kolidują z istniejącymi rezerwacjami',
  },
  series_not_found: { en: 'Series not found', pl: 'Seria nie znaleziona' },
  series_not_owner: { en: 'You can only cancel your own series', pl: 'Możesz odwołać tylko własną serię' },
  booking_not_found: { en: 'Booking not found', pl: 'Rezerwacja nie znaleziona' },
  booking_not_owner: { en: 'You can only cancel your own booking', pl: 'Możesz odwołać tylko własną rezerwację' },
  booking_already_ended: { en: 'This booking has already ended', pl: 'Ta rezerwacja już się zakończyła' },

  // Devices
  device_not_found: { en: 'Device not found', pl: 'Urządzenie nie znalezione' },
  device_offline: { en: 'The device is offline', pl: 'Urządzenie jest offline' },
  device_in_use: { en: 'The device is already in use', pl: 'Urządzenie jest już używane' },
  in_use: { en: 'The device is in use', pl: 'Urządzenie zajęte' },
  booked: { en: 'The device is booked', pl: 'Urządzenie jest zarezerwowane' },
  device_not_offline: { en: 'Only an offline device can be retired', pl: 'Można wycofać tylko urządzenie offline' },
  session_required: { en: 'Take over the device first', pl: 'Ta czynność wymaga przejęcia urządzenia' },
  command_required: { en: 'A command is required', pl: 'Polecenie jest wymagane' },
  path_required: { en: 'A path is required', pl: 'Ścieżka jest wymagana' },
  multipart_required: { en: 'A file upload is required', pl: 'Wymagane jest przesłanie pliku' },
  screenshot_failed: { en: 'Taking a screenshot failed', pl: 'Nie udało się zrobić zrzutu ekranu' },
  record_stop_failed: { en: 'Stopping the recording failed', pl: 'Nie udało się zatrzymać nagrania' },
  feature_disabled: { en: 'This feature is disabled in farm settings', pl: 'Ta funkcja jest wyłączona w ustawieniach farmy' },
  no_adb_keys: {
    en: 'You have no registered ADB key. Add the contents of ~/.android/adbkey.pub in your account settings.',
    pl: 'Nie masz zarejestrowanego klucza ADB. Dodaj zawartość ~/.android/adbkey.pub w ustawieniach konta.',
  },
  accessibility_unavailable: { en: 'Could not read or confirm VoiceOver state', pl: 'Nie udało się odczytać VoiceOver' },
  info_timeout: {
    en: 'Fetching device information timed out',
    pl: 'Przekroczono czas pobierania informacji o urządzeniu',
  },
  info_unavailable: { en: 'The iOS provider is unavailable', pl: 'Provider iOS jest niedostępny' },
  rotation_unavailable: { en: 'iOS refused to change the screen orientation', pl: 'iOS odmówił zmiany orientacji ekranu' },

  // ADB keys
  public_key_required: { en: 'A public key is required', pl: 'Klucz publiczny jest wymagany' },
  invalid_adb_key: {
    en: 'This is not a valid ADB public key (contents of ~/.android/adbkey.pub)',
    pl: 'To nie jest prawidłowy klucz publiczny ADB (zawartość ~/.android/adbkey.pub)',
  },
  adb_key_already_added: { en: 'This key is already added', pl: 'Ten klucz jest już dodany' },
  adb_key_taken: {
    en: 'This key is already registered to another account',
    pl: 'Ten klucz jest już zarejestrowany na innym koncie',
  },
  adb_key_not_found: { en: 'Key not found', pl: 'Klucz nie znaleziony' },

  // Artifacts, feedback, settings, tokens, pools, teams
  artifact_not_found: { en: 'Artifact not found', pl: 'Artefakt nie znaleziony' },
  unknown_artifact_kind: { en: 'Unknown artifact kind', pl: 'Nieznany rodzaj artefaktu' },
  artifact_file_gone: {
    en: 'The artifact file is no longer available on the provider',
    pl: 'Plik artefaktu nie jest już dostępny na providerze',
  },
  feedback_empty: { en: 'Give a rating or a comment', pl: 'Podaj ocenę albo komentarz' },
  invalid_feedback_status: { en: 'Status must be new or reviewed', pl: 'status musi być new albo reviewed' },
  feedback_not_found: { en: 'No such entry', pl: 'Nie ma takiego wpisu' },
  no_settings: { en: 'No settings to change', pl: 'Brak ustawień do zmiany' },
  invalid_settings: { en: 'Invalid settings', pl: 'Nieprawidłowe ustawienia' },
  title_required: { en: 'A title is required', pl: 'Tytuł jest wymagany' },
  invalid_token_ttl: {
    en: 'Expiry must be a number of days between 1 and {maxDays}',
    pl: 'Ważność musi być liczbą dni z zakresu 1–{maxDays}',
  },
  token_not_found: { en: 'Token not found', pl: 'Token nie znaleziony' },
  name_required: { en: 'A name is required', pl: 'Nazwa jest wymagana' },
  serial_required: { en: 'A serial number is required', pl: 'Numer seryjny jest wymagany' },
  pool_not_found: { en: 'Pool not found', pl: 'Pula nie znaleziona' },
  team_not_found: { en: 'Team not found', pl: 'Zespół nie znaleziony' },
};
