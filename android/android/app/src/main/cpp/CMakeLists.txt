# JNI bridge that starts Node.js (nodejs-mobile's libnode.so) for the torrent engine.
cmake_minimum_required(VERSION 3.22)
project(hoshi_node)

set(NODE_ROOT ${CMAKE_SOURCE_DIR}/../../../../../vendor/nodejs-mobile)

add_library(node SHARED IMPORTED)
set_target_properties(node PROPERTIES IMPORTED_LOCATION
    ${CMAKE_SOURCE_DIR}/../jniLibs/${ANDROID_ABI}/libnode.so)

add_library(hoshi-node SHARED node-bridge.cpp)
target_include_directories(hoshi-node PRIVATE ${NODE_ROOT}/include/node)
target_link_libraries(hoshi-node node log)
