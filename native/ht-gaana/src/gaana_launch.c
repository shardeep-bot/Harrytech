/* SPDX-License-Identifier: MIT
 * gaana-launch: started by launch.js as root. Gives the service its own view of the resolver (the uplink's DNS) and a
 * bounded memory disk for caches, then becomes the unprivileged uid 13162 for good and runs service.js. After the
 * backend launcher of pllanaio's MGU Browser (MIT, Copyright (c) 2026 Leon Pllana). Static, musl.
 *   gaana-launch <audio gid, or 0 without car sound> */
#define _GNU_SOURCE
#include <errno.h>
#include <grp.h>
#include <sched.h>
#include <stdio.h>
#include <stdlib.h>
#include <sys/mount.h>
#include <sys/stat.h>
#include <unistd.h>
#define UID 13162
#define BASE "/var/opt/ht-gaana"
static int root_dir(const char *p) { struct stat s; return !lstat(p, &s) && S_ISDIR(s.st_mode) && s.st_uid == 0 && !(s.st_mode & 0022); }
static int work_dir(const char *p) { return !mkdir(p, 0700) && !chown(p, UID, UID); }
int main(int argc, char **argv) {
    char *end, opts[96]; struct stat s;
    if (geteuid() || argc != 2) return 125;
    unsigned long gid = strtoul(argv[1], &end, 10);
    if (*end || gid > 65535) return 125;
    if (gid) { struct group *g = getgrnam("mgu_alsa"); if (!g || g->gr_gid != gid) return 125; }
    if (!root_dir("/var") || !root_dir("/var/opt") || !root_dir(BASE) || !root_dir(BASE "/network") || !root_dir(BASE "/work")) return 125;
    if (lstat(BASE "/network/resolv.conf", &s) || !S_ISREG(s.st_mode) || s.st_uid || (s.st_mode & 0022)) return 125;
    if (unshare(CLONE_NEWNS) || mount(NULL, "/", NULL, MS_REC | MS_PRIVATE, NULL) ||
        mount(BASE "/network/resolv.conf", "/etc/resolv.conf", NULL, MS_BIND, NULL)) { perror("gaana-launch: resolver"); return 125; }
    snprintf(opts, sizeof opts, "size=192m,nr_inodes=16384,mode=0700,uid=%d,gid=%d", UID, UID);
    if (mount("ht-gaana-work", BASE "/work", "tmpfs", MS_NODEV | MS_NOSUID | MS_NOEXEC, opts) ||
        !work_dir(BASE "/work/home") || !work_dir(BASE "/work/tmp") || !work_dir(BASE "/work/cache")) { perror("gaana-launch: work"); return 125; }
    if (setenv("HOME", BASE "/work/home", 1) || setenv("TMPDIR", BASE "/work/tmp", 1) || setenv("XDG_CACHE_HOME", BASE "/work/cache", 1)) return 125;
    /* SmartX makes its lock in the writer's primary group: the car's own sound group, where there is one */
    gid_t primary = gid ? (gid_t)gid : UID;
    if (setgroups(1, &primary) || setresgid(primary, primary, primary) || setresuid(UID, UID, UID) || !setuid(0)) { perror("gaana-launch: privileges"); return 125; }
    execl("/usr/bin/node", "node", BASE "/current/service.js", (char *)NULL);
    perror("gaana-launch: node");
    return 127;
}
