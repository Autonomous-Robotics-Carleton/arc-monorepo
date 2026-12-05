cmake_minimum_required(VERSION 3.8)
project(arc_testing NONE)

find_package(ament_cmake REQUIRED)
find_package(ament_cmake_python REQUIRED)

# What the other packages' tests wait with
ament_python_install_package(${PROJECT_NAME})

if(BUILD_TESTING)
  find_package(ament_cmake_pytest REQUIRED)
  find_package(ament_cmake_ros REQUIRED)
  # on a ROS domain of its own: colcon tests packages in parallel
  ament_add_ros_isolated_pytest_test(test_wait test/test_wait.py)
endif()

ament_package()
