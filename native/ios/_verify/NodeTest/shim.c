#include <stdint.h>
#include <stdatomic.h>
#include <arpa/inet.h>
#include <sys/socket.h>
#include <unistd.h>

static atomic_int refreshHeld;
static atomic_int refreshCount;
static atomic_int engineClosed;
static atomic_int testPeerPort;
static atomic_int wokeHeld;
static atomic_int wokeCount;
static atomic_int wokeKind;

void FaroTestHoldRefresh(int32_t held) { atomic_store(&refreshHeld, held); }
void FaroTestSetEngineClosed(int32_t closed) { atomic_store(&engineClosed, closed); }
int32_t FaroTsnetEngineClosed(int32_t handle) { return atomic_load(&engineClosed); }
int32_t FaroTestRefreshCount(void) { return atomic_load(&refreshCount); }
void FaroTestPeerPort(int32_t port) { atomic_store(&testPeerPort, port); }
int32_t FaroTsnetRefreshControl(int32_t handle) {
    atomic_fetch_add(&refreshCount, 1);
    while (atomic_load(&refreshHeld)) usleep(1000);
    return 0;
}

void FaroTsnetPrepareForClose(int32_t handle) { }
// A wake that looks for the node's paths again (`slept`) is counted, and lasts for as long as the test holds it.
// The last one's `slept` is kept: 1, or 2 for the return to the front of a sleep the node may have heard of.
void FaroTestHoldWoke(int32_t held) { atomic_store(&wokeHeld, held); }
int32_t FaroTestWokeCount(void) { return atomic_load(&wokeCount); }
int32_t FaroTestWokeKind(void) { return atomic_load(&wokeKind); }
int32_t FaroTsnetWoke(int32_t handle, int32_t slept) {
    if (!slept) return 0;
    atomic_store(&wokeKind, slept);
    atomic_fetch_add(&wokeCount, 1);
    while (atomic_load(&wokeHeld)) usleep(1000);
    return 0;
}
int32_t FaroTsnetPoll(int32_t handle) { return 0; }
int32_t FaroTsnetDialTimeout(int32_t handle, const char *network, const char *address,
                             int32_t timeout, int32_t *connection) {
    int port = atomic_load(&testPeerPort);
    if (port == 0) return -1;
    int fd = socket(AF_INET, SOCK_STREAM, 0);
    if (fd < 0) return -1;
    struct sockaddr_in addr = { .sin_len = sizeof(addr), .sin_family = AF_INET,
                                .sin_port = htons(port), .sin_addr = { .s_addr = htonl(INADDR_LOOPBACK) } };
    if (connect(fd, (struct sockaddr *)&addr, sizeof(addr)) != 0) {
        close(fd);
        return -1;
    }
    *connection = fd;
    return 0;
}
