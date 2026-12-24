// Starts Node.js inside the app process (nodejs-mobile) and sends its
// stdout / stderr to logcat (tag "HoshiEngine"). node::Start can only run
// once per process; NodeEnginePlugin makes sure of that.
#include <jni.h>
#include <android/log.h>
#include <pthread.h>
#include <unistd.h>
#include <cstdlib>
#include <cstring>
#include <string>
#include <vector>

#include "node.h"

static int pipeOut[2];
static int pipeErr[2];

static void *logPipe(void *arg) {
  int fd = *static_cast<int *>(arg);
  int priority = fd == pipeErr[0] ? ANDROID_LOG_ERROR : ANDROID_LOG_INFO;
  char buffer[2048];
  ssize_t size;
  while ((size = read(fd, buffer, sizeof buffer - 1)) > 0) {
    if (buffer[size - 1] == '\n') size--;
    buffer[size] = 0;
    __android_log_write(priority, "HoshiEngine", buffer);
  }
  return nullptr;
}

static void redirectOutput() {
  setvbuf(stdout, nullptr, _IOLBF, 0);
  setvbuf(stderr, nullptr, _IONBF, 0);
  pipe(pipeOut);
  pipe(pipeErr);
  dup2(pipeOut[1], STDOUT_FILENO);
  dup2(pipeErr[1], STDERR_FILENO);
  pthread_t out, err;
  pthread_create(&out, nullptr, logPipe, &pipeOut[0]);
  pthread_create(&err, nullptr, logPipe, &pipeErr[0]);
  pthread_detach(out);
  pthread_detach(err);
}

extern "C" JNIEXPORT jint JNICALL
Java_app_hoshi_android_NodeEnginePlugin_startNode(JNIEnv *env, jclass, jobjectArray arguments) {
  redirectOutput();
  jsize count = env->GetArrayLength(arguments);
  // node wants every argument in one contiguous block of memory
  std::vector<std::string> args;
  size_t total = 0;
  for (jsize i = 0; i < count; i++) {
    auto item = static_cast<jstring>(env->GetObjectArrayElement(arguments, i));
    const char *text = env->GetStringUTFChars(item, nullptr);
    args.emplace_back(text);
    total += args.back().size() + 1;
    env->ReleaseStringUTFChars(item, text);
    env->DeleteLocalRef(item);
  }
  char *block = static_cast<char *>(calloc(total, 1));
  std::vector<char *> argv;
  char *cursor = block;
  for (auto &arg : args) {
    memcpy(cursor, arg.c_str(), arg.size());
    argv.push_back(cursor);
    cursor += arg.size() + 1;
  }
  return node::Start(static_cast<int>(argv.size()), argv.data());
}
