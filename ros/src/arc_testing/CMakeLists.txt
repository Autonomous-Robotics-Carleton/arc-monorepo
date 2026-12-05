cmake_minimum_required(VERSION 3.8)
project(arc_testing NONE)

find_package(ament_cmake REQUIRED)
find_package(ament_cmake_python REQUIRED)

# What the other packages' tests wait with
ament_python_install_package(${PROJECT_NAME})

if(BUILD_TESTING)
  find_package(ament_cmake_pytest REQUIRED)
  ament_add_pytest_test(test_wait test/test_wait.py)
endif()

ament_package()
