# Third-party notices

**English** · [Polski](THIRD-PARTY-NOTICES.pl.md)

MobileDeviceFarm is licensed under [MIT](LICENSE). It does, however, use
third-party components - some are **bundled** in the repository (`vendor/`),
others are **required in the environment** (installed by the operator or run
as a separate process). Each of these components keeps its own license; the
notices required for using and redistributing them are collected below.

The full license texts - Apache License 2.0 and MIT - are in the appendices at
the end of this file.

---

## Components bundled in the repository (`vendor/`)

### scrcpy-server 4.1
- **What it is:** a server run on the Android device that streams the screen
  (H.264) and accepts input events. File: `vendor/scrcpy-server.jar`.
  MobileDeviceFarm uses **only** this server (pure Java) and decodes H.264 in
  the browser (WebCodecs) - it does not use the scrcpy desktop client or its
  dependencies (FFmpeg, SDL).
- **Copyright:** © 2018 Genymobile; © 2018-2025 Romain Vimont and contributors.
- **License:** Apache License 2.0 (see *Appendix A*).
- **Source:** https://github.com/Genymobile/scrcpy

> `vendor/mdf-uidump.jar` is **our own** component (a fast UI tree dump via
> UiAutomation) and falls under the project's MIT license - it is not
> third-party software.

---

## Tools required in the environment (not bundled in the repository)

The tools below must be installed on the farm machine. We do **not**
redistribute their binaries - the notices are given for information, and in
case any of them is ever included in a distribution package.

### Android platform-tools (`adb`)
- **Use:** host; controlling Android devices. Installed separately.
- **Copyright:** © Google / Android Open Source Project.
- **License:** Apache License 2.0 (see *Appendix A*).
- **Source:** https://developer.android.com/tools/releases/platform-tools

### go-ios
- **Use:** host (in `PATH`); userspace tunnel to iOS devices, starting WDA,
  HID messages. Installed separately.
- **Copyright:** © 2020 Daniel Paulus and go-ios contributors.
- **License:** MIT (see *Appendix B*). Authoritative text: `LICENSE` in the source repository.
- **Source:** https://github.com/danielpaulus/go-ios

### WebDriverAgent (Appium)
- **Use:** built and signed **locally** by the operator (see
  `docs/en/ios-setup.md`) - you clone the official repository and apply our
  `FBFastInputServer` addition. WDA code is **not** redistributed in this
  repository.
- **Copyright:** © Meta Platforms, Inc. and Appium contributors.
- **License:** Apache License 2.0 (see *Appendix A*).
- **Source:** https://github.com/appium/WebDriverAgent

### FFmpeg
- **Use:** run as an **external process** (`ffmpeg`) to record the iOS screen
  (MJPEG → MP4). It is neither bundled nor statically linked - the operator
  installs it themselves.
- **Copyright:** © the FFmpeg team and contributors.
- **License:** LGPL-2.1-or-later (some builds may be GPL, depending on the
  enabled components). Because we run it as a separate process, the FFmpeg
  license does not extend to MobileDeviceFarm code. **If you ever include an
  FFmpeg binary in a distribution**, the (L)GPL obligations will apply.
- **Source:** https://ffmpeg.org - license text: https://www.gnu.org/licenses/lgpl-2.1.html

### PostgreSQL
- **Use:** database (self-hosted, via Docker).
- **License:** PostgreSQL License (permissive, similar to BSD/MIT).
- **Source:** https://www.postgresql.org/about/licence/

### Redis
- **Use:** cache / pub-sub (self-hosted, via Docker).
- **License:** from version 7.4 - RSALv2 / SSPLv1 (source-available). Versions
  ≤ 7.2 were BSD-3-Clause. Self-hosting as an internal cache is allowed; the
  restrictions apply to offering Redis as a managed service to third parties.
  A purely OSS alternative: **Valkey** (a BSD-3-Clause fork, a drop-in
  replacement).
- **Source:** https://redis.io/legal/licenses/ · https://valkey.io

---

## npm and Go dependencies

The remaining runtime dependencies (among others Fastify, React, Vite, Tailwind
CSS - MIT; Drizzle ORM - Apache-2.0 / MIT; and the Go libraries used by go-ios)
keep their own licenses - mostly permissive ones (MIT, ISC, Apache-2.0, BSD).
The authoritative list is in:
- `package.json` + `pnpm-lock.yaml` (npm),
- the Go module metadata in the `go-ios` repository.

A combined npm license report can be generated with a tool such as
`pnpm licenses list`.

---

## Appendix A - Apache License 2.0

Applies to: scrcpy-server, Android platform-tools (adb), WebDriverAgent, Drizzle ORM.

```
                                 Apache License
                           Version 2.0, January 2004
                        http://www.apache.org/licenses/

   TERMS AND CONDITIONS FOR USE, REPRODUCTION, AND DISTRIBUTION

   1. Definitions.

      "License" shall mean the terms and conditions for use, reproduction,
      and distribution as defined by Sections 1 through 9 of this document.

      "Licensor" shall mean the copyright owner or entity authorized by
      the copyright owner that is granting the License.

      "Legal Entity" shall mean the union of the acting entity and all
      other entities that control, are controlled by, or are under common
      control with that entity. For the purposes of this definition,
      "control" means (i) the power, direct or indirect, to cause the
      direction or management of such entity, whether by contract or
      otherwise, or (ii) ownership of fifty percent (50%) or more of the
      outstanding shares, or (iii) beneficial ownership of such entity.

      "You" (or "Your") shall mean an individual or Legal Entity
      exercising permissions granted by this License.

      "Source" form shall mean the preferred form for making modifications,
      including but not limited to software source code, documentation
      source, and configuration files.

      "Object" form shall mean any form resulting from mechanical
      transformation or translation of a Source form, including but
      not limited to compiled object code, generated documentation,
      and conversions to other media types.

      "Work" shall mean the work of authorship, whether in Source or
      Object form, made available under the License, as indicated by a
      copyright notice that is included in or attached to the work
      (an example is provided in the Appendix below).

      "Derivative Works" shall mean any work, whether in Source or Object
      form, that is based on (or derived from) the Work and for which the
      editorial revisions, annotations, elaborations, or other modifications
      represent, as a whole, an original work of authorship. For the purposes
      of this License, Derivative Works shall not include works that remain
      separable from, or merely link (or bind by name) to the interfaces of,
      the Work and Derivative Works thereof.

      "Contribution" shall mean any work of authorship, including
      the original version of the Work and any modifications or additions
      to that Work or Derivative Works thereof, that is intentionally
      submitted to Licensor for inclusion in the Work by the copyright owner
      or by an individual or Legal Entity authorized to submit on behalf of
      the copyright owner. For the purposes of this definition, "submitted"
      means any form of electronic, verbal, or written communication sent
      to the Licensor or its representatives, including but not limited to
      communication on electronic mailing lists, source code control systems,
      and issue tracking systems that are managed by, or on behalf of, the
      Licensor for the purpose of discussing and improving the Work, but
      excluding communication that is conspicuously marked or otherwise
      designated in writing by the copyright owner as "Not a Contribution."

      "Contributor" shall mean Licensor and any individual or Legal Entity
      on behalf of whom a Contribution has been received by Licensor and
      subsequently incorporated within the Work.

   2. Grant of Copyright License. Subject to the terms and conditions of
      this License, each Contributor hereby grants to You a perpetual,
      worldwide, non-exclusive, no-charge, royalty-free, irrevocable
      copyright license to reproduce, prepare Derivative Works of,
      publicly display, publicly perform, sublicense, and distribute the
      Work and such Derivative Works in Source or Object form.

   3. Grant of Patent License. Subject to the terms and conditions of
      this License, each Contributor hereby grants to You a perpetual,
      worldwide, non-exclusive, no-charge, royalty-free, irrevocable
      (except as stated in this section) patent license to make, have made,
      use, offer to sell, sell, import, and otherwise transfer the Work,
      where such license applies only to those patent claims licensable
      by such Contributor that are necessarily infringed by their
      Contribution(s) alone or by combination of their Contribution(s)
      with the Work to which such Contribution(s) was submitted. If You
      institute patent litigation against any entity (including a
      cross-claim or counterclaim in a lawsuit) alleging that the Work
      or a Contribution incorporated within the Work constitutes direct
      or contributory patent infringement, then any patent licenses
      granted to You under this License for that Work shall terminate
      as of the date such litigation is filed.

   4. Redistribution. You may reproduce and distribute copies of the
      Work or Derivative Works thereof in any medium, with or without
      modifications, and in Source or Object form, provided that You
      meet the following conditions:

      (a) You must give any other recipients of the Work or Derivative
          Works a copy of this License; and

      (b) You must cause any modified files to carry prominent notices
          stating that You changed the files; and

      (c) You must retain, in the Source form of any Derivative Works
          that You distribute, all copyright, patent, trademark, and
          attribution notices from the Source form of the Work, excluding
          those notices that do not pertain to any part of the Derivative
          Works; and

      (d) If the Work includes a "NOTICE" text file as part of its
          distribution, then any Derivative Works that You distribute must
          include a readable copy of the attribution notices contained
          within such NOTICE file, excluding those notices that do not
          pertain to any part of the Derivative Works, in at least one
          of the following places: within a NOTICE text file distributed
          as part of the Derivative Works; within the Source form or
          documentation, if provided along with the Derivative Works; or,
          within a display generated by the Derivative Works, if and
          wherever such third-party notices normally appear. The contents
          of the NOTICE file are for informational purposes only and do
          not modify the License. You may add Your own attribution notices
          within Derivative Works that You distribute, alongside or as an
          addendum to the NOTICE text from the Work, provided that such
          additional attribution notices cannot be construed as modifying
          the License.

      You may add Your own copyright statement to Your modifications and
      may provide additional or different license terms and conditions
      for use, reproduction, or distribution of Your modifications, or
      for any such Derivative Works as a whole, provided Your use,
      reproduction, and distribution of the Work otherwise complies with
      the conditions stated in this License.

   5. Submission of Contributions. Unless You explicitly state otherwise,
      any Contribution intentionally submitted for inclusion in the Work
      by You to the Licensor shall be under the terms and conditions of
      this License, without any additional terms or conditions.
      Notwithstanding the above, nothing herein shall supersede or modify
      the terms of any separate license agreement you may have executed
      with Licensor regarding such Contributions.

   6. Trademarks. This License does not grant permission to use the trade
      names, trademarks, service marks, or product names of the Licensor,
      except as required for reasonable and customary use in describing the
      origin of the Work and reproducing the content of the NOTICE file.

   7. Disclaimer of Warranty. Unless required by applicable law or
      agreed to in writing, Licensor provides the Work (and each
      Contributor provides its Contributions) on an "AS IS" BASIS,
      WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or
      implied, including, without limitation, any warranties or conditions
      of TITLE, NON-INFRINGEMENT, MERCHANTABILITY, or FITNESS FOR A
      PARTICULAR PURPOSE. You are solely responsible for determining the
      appropriateness of using or redistributing the Work and assume any
      risks associated with Your exercise of permissions under this License.

   8. Limitation of Liability. In no event and under no legal theory,
      whether in tort (including negligence), contract, or otherwise,
      unless required by applicable law (such as deliberate and grossly
      negligent acts) or agreed to in writing, shall any Contributor be
      liable to You for damages, including any direct, indirect, special,
      incidental, or consequential damages of any character arising as a
      result of this License or out of the use or inability to use the
      Work (including but not limited to damages for loss of goodwill,
      work stoppage, computer failure or malfunction, or any and all
      other commercial damages or losses), even if such Contributor
      has been advised of the possibility of such damages.

   9. Accepting Warranty or Additional Liability. While redistributing
      the Work or Derivative Works thereof, You may choose to offer,
      and charge a fee for, acceptance of support, warranty, indemnity,
      or other liability obligations and/or rights consistent with this
      License. However, in accepting such obligations, You may act only
      on Your own behalf and on Your sole responsibility, not on behalf
      of any other Contributor, and only if You agree to indemnify,
      defend, and hold each Contributor harmless for any liability
      incurred by, or claims asserted against, such Contributor by reason
      of your accepting any such warranty or additional liability.

   END OF TERMS AND CONDITIONS
```

---

## Appendix B - MIT License

Applies to: go-ios (and most npm dependencies). The authoritative text with the
copyright notice is in the `LICENSE` file of each source repository.

```
MIT License

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```
