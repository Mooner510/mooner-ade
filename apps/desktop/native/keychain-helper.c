#include "keychain-signature.h"
#include <bsm/audit.h>
#include <errno.h>
#include <signal.h>
#include <stdio.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/un.h>
#include <unistd.h>

static const int connection = 3;
static const char service[] = "mooner-ade Safe Storage";
static const char account[] = "mooner-ade Key";

static bool trusted_peer(void) {
  audit_token_t token;
  socklen_t length = sizeof(token);
  if (getsockopt(connection, SOL_LOCAL, LOCAL_PEERTOKEN, &token, &length) != 0 || length != sizeof(token)) return false;
  CFDataRef audit = CFDataCreate(NULL, (const UInt8 *)&token, length);
  const void *keys[] = { kSecGuestAttributeAudit };
  const void *values[] = { audit };
  CFDictionaryRef attributes = CFDictionaryCreate(NULL, keys, values, 1, &kCFTypeDictionaryKeyCallBacks, &kCFTypeDictionaryValueCallBacks);
  SecCodeRef guest = NULL;
  SecStaticCodeRef executable = NULL;
  bool valid = SecCodeCopyGuestWithAttributes(NULL, attributes, kSecCSDefaultFlags, &guest) == errSecSuccess &&
      signed_process(guest, "com.mooner.ade") &&
      SecCodeCopyStaticCode(guest, kSecCSDefaultFlags, &executable) == errSecSuccess &&
      same_signer(executable, CFSTR("com.mooner.ade"), kSecCSStrictValidate | kSecCSCheckNestedCode);
  if (executable) CFRelease(executable);
  if (guest) CFRelease(guest);
  CFRelease(attributes);
  CFRelease(audit);
  return valid;
}

static bool send_bytes(const void *buffer, size_t length) {
  const unsigned char *bytes = buffer;
  while (length) {
    ssize_t count = write(connection, bytes, length);
    if (count < 0 && errno == EINTR) continue;
    if (count <= 0) return false;
    bytes += count;
    length -= (size_t)count;
  }
  return true;
}

int main(int argc, char **argv) {
  // In normal use no SecurityAgent window is allowed, including when the login keychain is locked.
  bool repair = argc == 2 && strcmp(argv[1], "repair") == 0;
  bool create = argc == 2 && strcmp(argv[1], "create") == 0;
  if (SecKeychainSetUserInteractionAllowed(repair) != errSecSuccess || !trusted_peer()) return 1;
  signal(SIGPIPE, SIG_IGN);
  char request;
  if (read(connection, &request, 1) != 1 || request != 'K') return 1;

  UInt32 length = 0;
  void *password = NULL;
  OSStatus status = SecKeychainFindGenericPassword(NULL, sizeof(service) - 1, service,
      sizeof(account) - 1, account, &length, &password, NULL);
  if (status == errSecItemNotFound && create) {
    unsigned char random[16];
    char secret[33];
    if (SecRandomCopyBytes(kSecRandomDefault, sizeof(random), random) != errSecSuccess) return 1;
    for (size_t i = 0; i < sizeof(random); i++) snprintf(secret + 2 * i, 3, "%02x", random[i]);
    status = SecKeychainAddGenericPassword(NULL, sizeof(service) - 1, service, sizeof(account) - 1, account, 32, secret, NULL);
    bool sent = status == errSecSuccess && send_bytes(secret, 32);
    memset_s(secret, sizeof(secret), 0, sizeof(secret));
    memset_s(random, sizeof(random), 0, sizeof(random));
    return sent ? 0 : 1;
  }
  bool sent = status == errSecSuccess && length > 0 && length <= 128 && send_bytes(password, length);
  if (password) {
    memset_s(password, length, 0, length);
    SecKeychainItemFreeContent(NULL, password);
  }
  return sent ? 0 : 1;
}
