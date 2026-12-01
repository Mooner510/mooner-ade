#include <Security/Security.h>
#include <CommonCrypto/CommonDigest.h>
#include <stdio.h>

static bool signed_process(SecCodeRef process, const char *identifier) {
  SecCodeRef self = NULL;
  SecStaticCodeRef own_code = NULL;
  CFDictionaryRef info = NULL, peer_info = NULL;
  CFDataRef leaf = NULL;
  CFStringRef expression = NULL;
  SecRequirementRef requirement = NULL;
  bool valid = false;
  if (SecCodeCopySelf(kSecCSDefaultFlags, &self) != errSecSuccess ||
      SecCodeCopyStaticCode(self, kSecCSDefaultFlags, &own_code) != errSecSuccess ||
      SecCodeCopySigningInformation(own_code, kSecCSSigningInformation, &info) != errSecSuccess) goto done;
  CFArrayRef certificates = CFDictionaryGetValue(info, kSecCodeInfoCertificates);
  if (!certificates || !CFArrayGetCount(certificates)) goto done;
  leaf = SecCertificateCopyData((SecCertificateRef)CFArrayGetValueAtIndex(certificates, 0));
  if (!leaf) goto done;
  unsigned char digest[CC_SHA1_DIGEST_LENGTH];
  char hex[CC_SHA1_DIGEST_LENGTH * 2 + 1];
  CC_SHA1(CFDataGetBytePtr(leaf), (CC_LONG)CFDataGetLength(leaf), digest);
  for (size_t i = 0; i < sizeof(digest); i++) snprintf(hex + 2 * i, 3, "%02x", digest[i]);
  expression = CFStringCreateWithFormat(NULL, NULL, CFSTR("identifier \"%s\" and certificate leaf = H\"%s\""), identifier, hex);
  if (!expression || SecRequirementCreateWithString(expression, kSecCSDefaultFlags, &requirement) != errSecSuccess ||
      SecCodeCheckValidity(process, kSecCSDefaultFlags, requirement) != errSecSuccess ||
      SecCodeCopySigningInformation(process, kSecCSSigningInformation, &peer_info) != errSecSuccess) goto done;
  CFNumberRef flags = CFDictionaryGetValue(peer_info, kSecCodeInfoFlags);
  int options = 0;
  if (!flags || !CFNumberGetValue(flags, kCFNumberIntType, &options) || !(options & kSecCodeSignatureRuntime)) goto done;
  CFDictionaryRef entitlements = CFDictionaryGetValue(peer_info, kSecCodeInfoEntitlementsDict);
  valid = !entitlements || (!CFDictionaryContainsKey(entitlements, CFSTR("com.apple.security.cs.allow-dyld-environment-variables")) &&
      !CFDictionaryContainsKey(entitlements, CFSTR("com.apple.security.get-task-allow")));
done:
  if (peer_info) CFRelease(peer_info);
  if (requirement) CFRelease(requirement);
  if (expression) CFRelease(expression);
  if (leaf) CFRelease(leaf);
  if (info) CFRelease(info);
  if (own_code) CFRelease(own_code);
  if (self) CFRelease(self);
  return valid;
}

// Match the leaf certificate by bytes. Requiring an identifier as well keeps another
// product signed with the same certificate outside this trust relationship.
static bool same_signer(SecStaticCodeRef candidate, CFStringRef identifier, SecCSFlags flags) {
  SecCodeRef self = NULL;
  SecStaticCodeRef own_code = NULL;
  CFDictionaryRef own_info = NULL, candidate_info = NULL;
  bool valid = false;
  if (SecStaticCodeCheckValidity(candidate, flags, NULL) != errSecSuccess ||
      SecCodeCopySelf(kSecCSDefaultFlags, &self) != errSecSuccess ||
      SecCodeCopyStaticCode(self, kSecCSDefaultFlags, &own_code) != errSecSuccess ||
      SecCodeCopySigningInformation(own_code, kSecCSSigningInformation, &own_info) != errSecSuccess ||
      SecCodeCopySigningInformation(candidate, kSecCSSigningInformation, &candidate_info) != errSecSuccess) goto done;

  CFStringRef name = CFDictionaryGetValue(candidate_info, kSecCodeInfoIdentifier);
  CFArrayRef own = CFDictionaryGetValue(own_info, kSecCodeInfoCertificates);
  CFArrayRef other = CFDictionaryGetValue(candidate_info, kSecCodeInfoCertificates);
  if (name && CFEqual(name, identifier) && own && other && CFArrayGetCount(own) && CFArrayGetCount(other)) {
    CFDataRef a = SecCertificateCopyData((SecCertificateRef)CFArrayGetValueAtIndex(own, 0));
    CFDataRef b = SecCertificateCopyData((SecCertificateRef)CFArrayGetValueAtIndex(other, 0));
    valid = a && b && CFEqual(a, b);
    if (a) CFRelease(a);
    if (b) CFRelease(b);
  }
done:
  if (candidate_info) CFRelease(candidate_info);
  if (own_info) CFRelease(own_info);
  if (own_code) CFRelease(own_code);
  if (self) CFRelease(self);
  return valid;
}
