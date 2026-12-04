#include "keychain-signature.h"
#include <errno.h>
#include <limits.h>
#include <CoreGraphics/CoreGraphics.h>
#include <node_api.h>
#include <signal.h>
#include <spawn.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/wait.h>
#include <unistd.h>

static bool trusted_helper(const char *file) {
  CFURLRef url = CFURLCreateFromFileSystemRepresentation(NULL, (const UInt8 *)file, strlen(file), false);
  if (!url) return false;
  SecStaticCodeRef executable = NULL;
  bool valid = SecStaticCodeCreateWithPath(url, kSecCSDefaultFlags, &executable) == errSecSuccess &&
      same_signer(executable, CFSTR("com.mooner.ade.keychain"), kSecCSStrictValidate);
  if (executable) CFRelease(executable);
  CFRelease(url);
  return valid;
}

static int spawn_helper(const char *file, char *operation, int socket, pid_t *pid) {
  posix_spawn_file_actions_t actions;
  posix_spawnattr_t attributes;
  int status = posix_spawn_file_actions_init(&actions);
  if (status) return status;
  status = posix_spawnattr_init(&attributes);
  if (!status) {
    status = posix_spawnattr_setflags(&attributes, POSIX_SPAWN_CLOEXEC_DEFAULT);
    if (!status) status = posix_spawn_file_actions_adddup2(&actions, socket, 3);
    char *const argv[] = { (char *)file, operation, NULL };
    char *const env[] = { NULL };
    if (!status) status = posix_spawn(pid, file, &actions, &attributes, argv, env);
    posix_spawnattr_destroy(&attributes);
  }
  posix_spawn_file_actions_destroy(&actions);
  return status;
}

static bool trusted_child(pid_t pid) {
  CFNumberRef value = CFNumberCreate(NULL, kCFNumberIntType, &pid);
  const void *keys[] = { kSecGuestAttributePid };
  const void *values[] = { value };
  CFDictionaryRef attributes = CFDictionaryCreate(NULL, keys, values, 1, &kCFTypeDictionaryKeyCallBacks, &kCFTypeDictionaryValueCallBacks);
  SecCodeRef guest = NULL;
  bool valid = SecCodeCopyGuestWithAttributes(NULL, attributes, kSecCSDefaultFlags, &guest) == errSecSuccess &&
      signed_process(guest, "com.mooner.ade.keychain");
  if (guest) CFRelease(guest);
  CFRelease(attributes);
  CFRelease(value);
  return valid;
}

// Why a read failed, as the thrown error's `code` (secure-storage.js decides from it whether the user is asked anything).
// KEYCHAIN_DENIED: the helper ran, was checked and answered "no" (the item's access list has not approved it, or the
// keychain is locked). KEYCHAIN_TIMEOUT: it did not answer in time, which happens right after an update while macOS
// still checks the new bundle's signature. KEYCHAIN_HELPER: it could not be started or trusted. Only DENIED can be
// something an approval fixes; the installed helper never changes (its code hash is what the keychain approved), so
// these causes are told apart here, on the app's side.
static napi_value read_key(napi_env env, napi_callback_info info) {
  size_t argc = 2, length = 0;
  napi_value argv[2], result;
  char file[PATH_MAX], operation[8];
  const char *reason = "KEYCHAIN_HELPER";
  if (napi_get_cb_info(env, info, &argc, argv, NULL, NULL) != napi_ok || argc != 2 ||
      napi_get_value_string_utf8(env, argv[0], NULL, 0, &length) != napi_ok || length >= sizeof(file) ||
      napi_get_value_string_utf8(env, argv[0], file, sizeof(file), &length) != napi_ok || length != strlen(file) ||
      napi_get_value_string_utf8(env, argv[1], NULL, 0, &length) != napi_ok || length >= sizeof(operation) ||
      napi_get_value_string_utf8(env, argv[1], operation, sizeof(operation), &length) != napi_ok || length != strlen(operation) ||
      !trusted_helper(file)) goto unavailable;

  int pair[2];
  if (socketpair(AF_UNIX, SOCK_STREAM, 0, pair) != 0) goto unavailable;
  struct timeval timeout = { .tv_sec = strcmp(operation, "repair") == 0 ? 180 : 15 };
  pid_t pid;
  int yes = 1;
  int status = setsockopt(pair[0], SOL_SOCKET, SO_NOSIGPIPE, &yes, sizeof(yes));
  if (!status) status = setsockopt(pair[0], SOL_SOCKET, SO_RCVTIMEO, &timeout, sizeof(timeout));
  if (!status) status = spawn_helper(file, operation, pair[1], &pid);
  close(pair[1]);
  if (status) { close(pair[0]); goto unavailable; }

  unsigned char password[129];
  size_t used = 0;
  ssize_t count = -1;
  bool trusted = trusted_child(pid), timed_out = false;
  if (trusted && write(pair[0], "K", 1) == 1) {
    do {
      count = read(pair[0], password + used, sizeof(password) - used);
      if (count > 0) used += count;
    } while ((count > 0 && used < sizeof(password)) || (count < 0 && errno == EINTR));
    timed_out = count < 0 && (errno == EAGAIN || errno == EWOULDBLOCK);
  }
  if (count != 0 || used == sizeof(password)) kill(pid, SIGKILL);
  close(pair[0]);
  pid_t waited;
  do { waited = waitpid(pid, &status, 0); } while (waited < 0 && errno == EINTR);
  bool valid = count == 0 && used > 0 && used < sizeof(password) && waited == pid && WIFEXITED(status) && WEXITSTATUS(status) == 0;
  if (valid) valid = napi_create_buffer_copy(env, used, password, NULL, &result) == napi_ok;
  memset_s(password, sizeof(password), 0, sizeof(password));
  if (valid) return result;
  if (timed_out) reason = "KEYCHAIN_TIMEOUT";
  // A trusted helper that closed the socket without a key and exited on its own with a failure: the keychain said no.
  else if (trusted && count == 0 && used == 0 && waited == pid && WIFEXITED(status) && WEXITSTATUS(status) != 0) reason = "KEYCHAIN_DENIED";
unavailable:
  napi_throw_error(env, reason, "Keychain key unavailable");
  return NULL;
}

// Tells a locked login keychain (waiting for the screen unlock) from one that has not approved the helper yet:
// the first needs no action from us, the second needs the one-time approval.
static napi_value keychain_locked(napi_env env, napi_callback_info info) {
  SecKeychainRef keychain = NULL;
  SecKeychainStatus state = 0;
  bool locked = false;
  if (SecKeychainCopyDefault(&keychain) == errSecSuccess && SecKeychainGetStatus(keychain, &state) == errSecSuccess) locked = !(state & kSecUnlockStateStatus);
  if (keychain) CFRelease(keychain);
  napi_value result;
  return napi_get_boolean(env, locked, &result) == napi_ok ? result : NULL;
}

// Where macOS's own Keychain window is on screen ({ x, y, width, height } in points, origin at the top left of the main display).
// The window list gives owner and bounds without the Screen Recording permission; it is how the in-app guide finds the window.
static napi_value security_windows(napi_env env, napi_callback_info info) {
  napi_value result;
  if (napi_create_array(env, &result) != napi_ok) return NULL;
  CFArrayRef list = CGWindowListCopyWindowInfo(kCGWindowListOptionOnScreenOnly, kCGNullWindowID);
  if (!list) return result;
  uint32_t used = 0;
  for (CFIndex i = 0; i < CFArrayGetCount(list); i++) {
    CFDictionaryRef window = CFArrayGetValueAtIndex(list, i);
    CFStringRef owner = CFDictionaryGetValue(window, kCGWindowOwnerName);
    CFDictionaryRef bounds = CFDictionaryGetValue(window, kCGWindowBounds);
    CGRect frame;
    if (!owner || !CFEqual(owner, CFSTR("SecurityAgent")) || !bounds || !CGRectMakeWithDictionaryRepresentation(bounds, &frame) ||
        frame.size.width < 200 || frame.size.height < 100) continue;
    napi_value entry, value;
    if (napi_create_object(env, &entry) != napi_ok) continue;
    const char *names[] = { "x", "y", "width", "height" };
    const double numbers[] = { frame.origin.x, frame.origin.y, frame.size.width, frame.size.height };
    for (int k = 0; k < 4; k++) {
      if (napi_create_double(env, numbers[k], &value) != napi_ok || napi_set_named_property(env, entry, names[k], value) != napi_ok) break;
    }
    napi_set_element(env, result, used++, entry);
  }
  CFRelease(list);
  return result;
}

static napi_value Init(napi_env env, napi_value exports) {
  // Applies only to this process. The login keychain and its ACLs are unchanged.
  if (SecKeychainSetUserInteractionAllowed(false) != errSecSuccess) {
    napi_throw_error(env, NULL, "Could not disable Keychain dialogs");
    return NULL;
  }
  napi_value method, locked, windows;
  if (napi_create_function(env, "readKey", NAPI_AUTO_LENGTH, read_key, NULL, &method) != napi_ok ||
      napi_set_named_property(env, exports, "readKey", method) != napi_ok ||
      napi_create_function(env, "locked", NAPI_AUTO_LENGTH, keychain_locked, NULL, &locked) != napi_ok ||
      napi_set_named_property(env, exports, "locked", locked) != napi_ok ||
      napi_create_function(env, "securityWindows", NAPI_AUTO_LENGTH, security_windows, NULL, &windows) != napi_ok ||
      napi_set_named_property(env, exports, "securityWindows", windows) != napi_ok) return NULL;
  return exports;
}

NAPI_MODULE(keychain_interaction, Init)
