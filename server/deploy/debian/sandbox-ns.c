// On restricted kernels systemd accepts a connection on a group-only socket.
// The one-shot helper returns a namespace owned by the kernel-identified peer.
// No selectable AppArmor profile grants permission to create user namespaces.
#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <grp.h>
#include <linux/capability.h>
#include <sched.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/prctl.h>
#include <sys/socket.h>
#include <sys/syscall.h>
#include <sys/uio.h>
#include <sys/un.h>
#include <unistd.h>

static void fail(const char *operation) {
    perror(operation);
    _exit(1);
}

static void write_map(const char *path, const char *value) {
    int fd = open(path, O_WRONLY | O_CLOEXEC);
    if (fd < 0 || write(fd, value, strlen(value)) != (ssize_t)strlen(value) || close(fd) < 0)
        fail(path);
}

static void map_namespace(uid_t uid, gid_t gid) {
    char user[64], group[64];
    snprintf(user, sizeof(user), "0 %u 1\n", (unsigned)uid);
    snprintf(group, sizeof(group), "0 %u 1\n", (unsigned)gid);
    // procfs uses dumpability to assign the mapping files to the caller. At
    // this point every capability belongs solely to the fresh user namespace.
    if (prctl(PR_SET_DUMPABLE, 1L) < 0) fail("namespace mapping");
    write_map("/proc/self/uid_map", user);
    write_map("/proc/self/setgroups", "deny\n");
    write_map("/proc/self/gid_map", group);
}

static int transfer_namespace(int socket, int ns) {
    char byte = 1;
    struct iovec iov = { &byte, 1 };
    union { struct cmsghdr align; char bytes[CMSG_SPACE(sizeof(int))]; } control = {0};
    struct msghdr msg = { .msg_iov = &iov, .msg_iovlen = 1, .msg_control = control.bytes, .msg_controllen = sizeof(control) };
    if (ns >= 0) {
        struct cmsghdr *c = CMSG_FIRSTHDR(&msg);
        c->cmsg_level = SOL_SOCKET;
        c->cmsg_type = SCM_RIGHTS;
        c->cmsg_len = CMSG_LEN(sizeof(ns));
        memcpy(CMSG_DATA(c), &ns, sizeof(ns));
        if (sendmsg(socket, &msg, MSG_NOSIGNAL) != 1) fail("send private namespace");
    } else {
        ssize_t received = recvmsg(socket, &msg, MSG_CMSG_CLOEXEC);
        if (received < 0) fail("receive private namespace");
        if (received != 1 || byte != 1 || (msg.msg_flags & MSG_CTRUNC)) {
            fputs("Faro namespace provider returned no namespace\n", stderr);
            _exit(1);
        }
        struct cmsghdr *c = CMSG_FIRSTHDR(&msg);
        if (!c || c->cmsg_level != SOL_SOCKET || c->cmsg_type != SCM_RIGHTS || c->cmsg_len != CMSG_LEN(sizeof(ns)))
            fail("namespace descriptor");
        memcpy(&ns, CMSG_DATA(c), sizeof(ns));
    }
    return ns;
}

#ifdef NAMESPACE_PROVIDER
int main(void) {
    // This static program reads the kernel's peer identity and executes nothing.
    // The caller cannot supply an identity, a pathname, a command or a mapping.
    struct ucred peer;
    socklen_t size = sizeof(peer);
    if (close_range(3, ~0U, 0) < 0) fail("namespace provider descriptors");
    if (getuid() != 0 || getsockopt(0, SOL_SOCKET, SO_PEERCRED, &peer, &size) < 0 ||
        size != sizeof(peer) || peer.pid <= 0 || peer.uid == 0 || peer.gid == 0 ||
        peer.uid == (uid_t)-1 || peer.gid == (gid_t)-1) return 1;
    char label[256] = {0};
    socklen_t len = sizeof(label) - 1;
    if (getsockopt(0, SOL_SOCKET, SO_PEERSEC, label, &len) < 0 ||
        (strcmp(label, "faro-sandbox") != 0 && strcmp(label, "faro-sandbox (enforce)") != 0)) {
        fputs("unrecognized sandbox namespace client\n", stderr);
        return 1;
    }
    if (prctl(PR_SET_KEEPCAPS, 1L) < 0 || setgroups(0, NULL) < 0 ||
        setresgid(peer.gid, peer.gid, peer.gid) < 0 || setresuid(peer.uid, peer.uid, peer.uid) < 0 ||
        prctl(PR_SET_DUMPABLE, 0L) < 0) fail("namespace owner");
    struct __user_cap_header_struct hdr = { .version = _LINUX_CAPABILITY_VERSION_3 };
    struct __user_cap_data_struct caps[2] = {{0}};
    caps[0].effective = caps[0].permitted = 1U << CAP_SYS_ADMIN;
    if (syscall(SYS_capset, &hdr, caps) < 0 || prctl(PR_SET_KEEPCAPS, 0L) < 0) fail("namespace capability");
    if (unshare(CLONE_NEWUSER) < 0) fail("create private user namespace");
    map_namespace(peer.uid, peer.gid);
    int ns = open("/proc/self/ns/user", O_RDONLY | O_CLOEXEC);
    if (ns < 0) fail("pin private namespace");
    transfer_namespace(0, ns);
    return 0;
}
#else
static int restricted(void) {
    const char *path = "/proc/sys/kernel/apparmor_restrict_unprivileged_userns";
    int fd = open(path, O_RDONLY | O_CLOEXEC);
    if (fd < 0 && errno == ENOENT) return 0;
    char value;
    if (fd < 0 || read(fd, &value, 1) != 1 || close(fd) < 0 || (value != '0' && value != '1')) fail(path);
    return value == '1';
}

int main(int argc, char **argv) {
    if (argc < 4 || prctl(PR_SET_PDEATHSIG, SIGKILL) < 0 || getppid() != atoi(argv[1])) return 1;
    // A plain Debian kernel needs no privileged service. When AppArmor governs
    // the launcher, the socket supplies only the namespace for this exact label.
    char label[256] = {0};
    int attr = open("/proc/self/attr/apparmor/current", O_RDONLY | O_CLOEXEC);
    if (attr < 0) attr = open("/proc/self/attr/current", O_RDONLY | O_CLOEXEC);
    if (attr >= 0) {
        if (read(attr, label, sizeof(label) - 1) < 0) label[0] = 0;
        close(attr);
        label[strcspn(label, "\n")] = 0;
    }
    if (strcmp(label, "faro-sandbox (enforce)") == 0) {
        const struct sockaddr_un addr = { .sun_family = AF_UNIX, .sun_path = "/run/faro-sandbox.socket" };
        int fd = socket(AF_UNIX, SOCK_STREAM | SOCK_CLOEXEC, 0);
        if (fd < 0) fail("namespace socket");
        if (connect(fd, (const struct sockaddr *)&addr, sizeof(addr)) < 0) {
            if (errno == EACCES) { fputs("FARO_SANDBOX_GROUP\n", stderr); return 1; }
            fail("/run/faro-sandbox.socket");
        }
        int ns = transfer_namespace(fd, -1);
        close(fd);
        if (setns(ns, CLONE_NEWUSER) < 0) fail("enter private user namespace");
        close(ns);
    } else {
        if (restricted()) {
            fputs("Faro sandbox AppArmor profile is not enforced\n", stderr);
            return 1;
        }
        uid_t uid = getuid();
        gid_t gid = getgid();
        if (unshare(CLONE_NEWUSER) < 0) fail("create private user namespace");
        map_namespace(uid, gid);
    }
    if (getuid() != 0 || unshare(CLONE_NEWNET) < 0) fail("create private network namespace");
    char *env[] = {"PATH=/usr/sbin:/usr/bin:/sbin:/bin", NULL};
    argv[0] = "/usr/lib/faro-server/sandbox-net";
    char **args = calloc((size_t)argc + 2, sizeof(*args));
    if (!args) fail("sandbox arguments");
    args[0] = argv[0];
    args[1] = "setup";
    for (int i = 1; i < argc; ++i) args[i + 1] = argv[i];
    execve(args[0], args, env);
    fail("sandbox setup");
}
#endif
