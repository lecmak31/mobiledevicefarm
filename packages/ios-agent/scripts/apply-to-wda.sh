#!/bin/bash
#
# Applies the thin input channel (Fast Input) onto a WebDriverAgent clone/fork.
#
# Single source of truth = this monorepo (packages/ios-agent). The WDA fork stays
# "clean upstream + one thin integration commit", easy to rebase onto new WDA
# releases. The script is idempotent — safe to run after every fork update.
#
# Usage:
#   packages/ios-agent/scripts/apply-to-wda.sh /path/to/WebDriverAgent
#
# Requires: ruby with the `xcodeproj` gem (gem install --user-install xcodeproj).
#
set -euo pipefail

WDA="${1:-}"
[ -n "$WDA" ] || { echo "Usage: $0 /path/to/WebDriverAgent" >&2; exit 1; }
[ -d "$WDA/WebDriverAgentLib" ] || { echo "This doesn't look like a WDA clone: no WebDriverAgentLib" >&2; exit 1; }
[ -e "$WDA/WebDriverAgent.xcodeproj" ] || { echo "No WebDriverAgent.xcodeproj" >&2; exit 1; }

SRC="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"   # packages/ios-agent
PROJ="$WDA/WebDriverAgent.xcodeproj/project.pbxproj"
WEBSERVER="$WDA/WebDriverAgentLib/Routing/FBWebServer.m"

echo "==> 1/3 Copying FBFastInputServer.{h,m}"
cp "$SRC/WebDriverAgentLib/FBFastInputServer.h" "$SRC/WebDriverAgentLib/FBFastInputServer.m" \
   "$WDA/WebDriverAgentLib/"

echo "==> 2/3 Adding to the WebDriverAgentLib target (idempotent)"
ruby - "$WDA" <<'RUBY'
require 'xcodeproj'
wda = ARGV[0]
proj = Xcodeproj::Project.open(File.join(wda, 'WebDriverAgent.xcodeproj'))
target = proj.targets.find { |t| t.name == 'WebDriverAgentLib' } or abort 'no WebDriverAgentLib target'
group = proj.main_group.find_subpath('WebDriverAgentLib', true)

%w[FBFastInputServer.h FBFastInputServer.m].each do |f|
  if group.files.any? { |x| x.display_name == f }
    puts "   already present: #{f}"; next
  end
  ref = group.new_reference(f)
  # Path from the project root — reliable regardless of group nesting (a group
  # can compute a wrong relative path — see history).
  ref.source_tree = 'SOURCE_ROOT'
  ref.path = "WebDriverAgentLib/#{f}"
  target.source_build_phase.add_file_reference(ref) if f.end_with?('.m')
  puts "   added: #{f}"
end
proj.save
RUBY

echo "==> 3/3 Inserting the server startup into FBWebServer.m (idempotent)"
if grep -q "FBFastInputServer" "$WEBSERVER"; then
  echo "   already inserted"
else
  perl -0pi -e 's/#import "FBWebServer.h"\n/#import "FBWebServer.h"\n#import "FBFastInputServer.h"\n/' "$WEBSERVER"
  perl -0pi -e 's/  \[self startHTTPServer\];\n  \[self initScreenshotsBroadcaster\];/  [self startHTTPServer];\n  \/\/ Fast Input thin channel - farm addition, see packages\/ios-agent.\n  [[FBFastInputServer sharedServer] startOnPort:8300 error:nil];\n  [self initScreenshotsBroadcaster];/' "$WEBSERVER"
  grep -q "FBFastInputServer" "$WEBSERVER" || { echo "   ERROR: failed to insert startup — check FBWebServer.m manually" >&2; exit 1; }
  echo "   inserted"
fi

cat <<INFO

Done. Addon applied to: $WDA

Build (substitute your TEAM ID and a unique bundle id):
  xcodebuild build-for-testing \\
    -project "$WDA/WebDriverAgent.xcodeproj" \\
    -scheme WebDriverAgentRunner \\
    -destination 'id=<UDID>' \\
    -allowProvisioningUpdates \\
    DEVELOPMENT_TEAM=<TEAM_ID> \\
    PRODUCT_BUNDLE_IDENTIFIER=<your.unique.bundle>

Then: run (test-without-building), iproxy 8300 8300, and the client from host/.
INFO
