#!/usr/bin/env bash
set -euo pipefail

scratch=$(mktemp -d "${RUNNER_TEMP:?}/async-storage.XXXXXX")
mkdir "$scratch/React"
for header in RCTBridgeModule RCTInvalidating RCTConvert RCTLog RCTUtils; do
  printf '#import "Bridge.h"\n' > "$scratch/React/$header.h"
done
cat > "$scratch/React/Bridge.h" <<'HEADER'
#pragma once
#import <Foundation/Foundation.h>
#import <CommonCrypto/CommonDigest.h>
typedef void (^RCTResponseSenderBlock)(NSArray *);
@protocol RCTBridgeModule <NSObject>
- (dispatch_queue_t)methodQueue;
@end
@protocol RCTInvalidating <NSObject>
- (void)invalidate;
@end
#define RCT_EXPORT_MODULE()
#define RCT_EXPORT_METHOD(signature) - (void)signature
#define RCTAssertThread(...) ((void)0)
#define RCTLogWarn(...) ((void)0)
#define RCTLogError(...) ((void)0)
#define RCTLogTrace(...) ((void)0)
#define RCTNullIfNil(value) ((value) ?: [NSNull null])
static NSDictionary *RCTMakeError(NSString *message, id details, NSDictionary *extra) {
  NSMutableDictionary *error = [@{@"message": message} mutableCopy];
  if (extra) {
    [error addEntriesFromDictionary:extra];
  }
  return error;
}
#define RCTMakeAndLogError(arguments...) RCTMakeError(arguments)
static NSDictionary *RCTJSErrorFromNSError(NSError *error) {
  return RCTMakeError(error.localizedDescription, nil, nil);
}
static NSString *RCTJSONStringify(id value, NSError **error) {
  NSData *data = [NSJSONSerialization dataWithJSONObject:value options:0 error:error];
  return data ? [[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding] : nil;
}
static id RCTJSONParse(NSString *value, NSError **error) {
  return [NSJSONSerialization JSONObjectWithData:[value dataUsingEncoding:NSUTF8StringEncoding]
                                         options:NSJSONReadingFragmentsAllowed error:error];
}
static id RCTJSONParseMutable(NSString *value, NSError **error) {
  return [NSJSONSerialization JSONObjectWithData:[value dataUsingEncoding:NSUTF8StringEncoding]
                                         options:NSJSONReadingMutableContainers error:error];
}
static NSString *RCTMD5Hash(NSString *value) {
  unsigned char digest[CC_MD5_DIGEST_LENGTH];
  NSData *data = [value dataUsingEncoding:NSUTF8StringEncoding];
  CC_MD5(data.bytes, (CC_LONG)data.length, digest);
  NSMutableString *hash = [NSMutableString string];
  for (size_t i = 0; i < sizeof(digest); ++i) {
    [hash appendFormat:@"%02x", digest[i]];
  }
  return hash;
}
HEADER
# The adapter is the pinned production translation unit; only React registration, the scratch
# container location, and the unlinked React utility functions are replaced in this harness.
cat > "$scratch/Driver.mm" <<'DRIVER'
#import <Foundation/Foundation.h>
static NSString *scratchRoot;
static NSArray<NSString *> *ScratchPaths(NSSearchPathDirectory directory, NSSearchPathDomainMask domain, BOOL expandTilde) {
  return @[[scratchRoot stringByAppendingPathComponent:directory == NSDocumentDirectory ? @"Documents" : @"Support"]];
}
@interface ScratchBundle : NSObject
+ (instancetype)mainBundle;
- (NSString *)bundleIdentifier;
- (id)objectForInfoDictionaryKey:(NSString *)key;
@end
@implementation ScratchBundle
+ (instancetype)mainBundle { return [ScratchBundle new]; }
- (NSString *)bundleIdentifier { return @"quirky.async-storage-fixture"; }
- (id)objectForInfoDictionaryKey:(NSString *)key { return nil; }
@end
#define NSSearchPathForDirectoriesInDomains ScratchPaths
#define NSBundle ScratchBundle
#import "RNCAsyncStorage.mm"
#undef NSBundle
#undef NSSearchPathForDirectoriesInDomains

static void Require(BOOL ok, NSString *message) {
  if (!ok) {
    fprintf(stderr, "%s\n", message.UTF8String);
    exit(1);
  }
}

static void Write(NSData *bytes, NSString *path) {
  Require([[NSFileManager defaultManager] createDirectoryAtPath:path.stringByDeletingLastPathComponent
                                   withIntermediateDirectories:YES attributes:nil error:NULL], @"create scratch directory");
  Require([bytes writeToFile:path atomically:YES], @"write scratch fixture");
}

int main(int argc, char **argv) {
  @autoreleasepool {
    Require(argc == 3, @"expected scratch root and scenario");
    scratchRoot = @(argv[1]);
    NSString *scenario = @(argv[2]);
    NSString *const latch = @"quirky:e2ee-v2-hosts";
    NSString *const marker = @"quirky:e2ee-v2-hosts:fail-closed";
    NSString *const pinList = @"[\"AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=\"]";
    NSString *manifestPath = RCTCreateStorageDirectoryPath(RCTGetManifestFilePath());
    NSFileManager *files = [NSFileManager defaultManager];
    BOOL expectErrors = NO;
    NSData *manifest = nil;
    if ([scenario isEqualToString:@"fresh"]) {
        Require(![files fileExistsAtPath:manifestPath], @"fresh fixture must start without a manifest");
    } else if ([scenario isEqualToString:@"empty"]) {
        manifest = [@"{}" dataUsingEncoding:NSUTF8StringEncoding];
    } else if ([scenario isEqualToString:@"prior-pin"] || [scenario isEqualToString:@"old-directory"]) {
        manifest = [NSJSONSerialization dataWithJSONObject:@{latch: pinList} options:0 error:NULL];
    } else if ([scenario isEqualToString:@"old-marker"]) {
        manifest = [NSJSONSerialization dataWithJSONObject:@{latch: pinList, marker: @"{\"released\":[]}"} options:0 error:NULL];
    } else if ([scenario isEqualToString:@"truncated"]) {
        manifest = [@"{\"quirky:e2ee-v2-hosts\":" dataUsingEncoding:NSUTF8StringEncoding];
        expectErrors = YES;
    } else if ([scenario isEqualToString:@"wrong-shape"]) {
        manifest = [@"[]" dataUsingEncoding:NSUTF8StringEncoding];
        expectErrors = YES;
    } else if ([scenario isEqualToString:@"wrong-value"]) {
        manifest = [@"{\"other\":false}" dataUsingEncoding:NSUTF8StringEncoding];
        expectErrors = YES;
    } else if ([scenario isEqualToString:@"non-utf8"]) {
        manifest = [@"{}" dataUsingEncoding:NSUTF16StringEncoding];
        expectErrors = YES;
    } else if ([scenario isEqualToString:@"orphaned-file"]) {
        Write([@"previous spilled value" dataUsingEncoding:NSUTF8StringEncoding], [RCTGetStorageDirectory() stringByAppendingPathComponent:@"orphan"]);
        expectErrors = YES;
    } else if ([scenario isEqualToString:@"missing-spill"] || [scenario isEqualToString:@"present-spill"]) {
        manifest = [NSJSONSerialization dataWithJSONObject:@{latch: [NSNull null]} options:0 error:NULL];
        expectErrors = [scenario isEqualToString:@"missing-spill"];
        if (!expectErrors) {
            Write([pinList dataUsingEncoding:NSUTF8StringEncoding], [RCTGetStorageDirectory() stringByAppendingPathComponent:RCTMD5Hash(latch)]);
        }
    } else {
        Require(NO, @"unknown scenario");
    }
    if (manifest) {
      NSString *seedPath = [scenario isEqualToString:@"old-directory"]
          ? RCTCreateManifestFilePath(RCTCreateStorageDirectoryPath_deprecated(RCTStorageDirectory))
          : manifestPath;
      Write(manifest, seedPath);
    }
    RNCAsyncStorage *storage = [RNCAsyncStorage new];
    __block NSArray *response = nil;
    dispatch_sync(RCTGetMethodQueue(), ^{
      [storage multiGet:@[latch, marker] callback:^(NSArray *result) { response = result; }];
      Require(response.count == 2 && ((response[0] != [NSNull null]) == expectErrors), @"expected distinct callback error or record result");
      if (expectErrors) {
        [storage multiGet:@[latch, marker] callback:^(NSArray *result) {
          Require(result[0] != [NSNull null], @"repeat read must not promote uncertainty to absence");
        }];
        if (![scenario isEqualToString:@"missing-spill"]) {
          [storage multiSet:@[@[@"unrelated-preference", @"scratch"]] callback:^(NSArray *result) {
            Require(result[0] != [NSNull null], @"unrelated write must not replace unreadable manifest");
          }];
          NSData *after = [NSData dataWithContentsOfFile:manifestPath];
          Require(manifest ? [after isEqualToData:manifest] : !after, @"original manifest must be unchanged");
        }
      }
    });
    NSDictionary *record = @{@"scenario": scenario, @"response": response};
    NSData *json = [NSJSONSerialization dataWithJSONObject:record options:0 error:NULL];
    Require(json != nil, @"encode bridge response");
    printf("%s\n", [[NSString alloc] initWithData:json encoding:NSUTF8StringEncoding].UTF8String);
  }
}
DRIVER
xcrun --sdk macosx clang++ -x objective-c++ -fobjc-arc -fblocks -framework Foundation \
  -I "$scratch" -I "$PWD/node_modules/@react-native-async-storage/async-storage/ios" \
  "$scratch/Driver.mm" -o "$scratch/driver"
for scenario in fresh empty prior-pin old-directory old-marker truncated wrong-shape wrong-value non-utf8 orphaned-file missing-spill present-spill; do
  "$scratch/driver" "$(mktemp -d "$scratch/$scenario.XXXXXX")" "$scenario"
done
