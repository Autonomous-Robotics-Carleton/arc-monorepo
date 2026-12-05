cmake_minimum_required(VERSION 3.8)
project(arc_logging)

find_package(ament_cmake REQUIRED)
find_package(ament_cmake_python REQUIRED)

# The node, and what it runs (the run's plan, name and record, the
# recorder's command line), shared with the tests
ament_python_install_package(${PROJECT_NAME})
install(PROGRAMS scripts/logger DESTINATION lib/${PROJECT_NAME})
install(DIRECTORY launch DESTINATION share/${PROJECT_NAME})

if(BUILD_TESTING)
  find_package(ament_cmake_pytest REQUIRED)
  find_package(launch_testing_ament_cmake REQUIRED)
  # Each launch test on a ROS domain of its own (ament_cmake_ros): colcon tests
  # packages in parallel, and another package's recorder or player on the same
  # domain subscribes to and publishes on this test's topics
  find_package(ament_cmake_ros REQUIRED)
  set(ISOLATED RUNNER ${ament_cmake_ros_DIR}/run_test_isolated.py)
  ament_add_pytest_test(test_recorder test/test_recorder.py)
  # What it promises against what it depends on: rosbag2, bringup, systems/
  ament_add_pytest_test(test_contract test/test_contract.py)
  # The node and recorder as real processes: killed, excluding, latched, the drive untouched
  ament_add_pytest_test(test_process test/test_process.py TIMEOUT 240)
  # A short run in chunks with a crashing experiment, read back from the log
  add_launch_test(test/test_logging.py TIMEOUT 120 ${ISOLATED})
  # The operator is warned on /diagnostics, and the platform isn't stopped
  foreach(case log_off no_log_dir low_space low_space_running recorder_dies fails_to_start
                bad_exclude)
    add_launch_test(test/test_warnings.py
      TARGET test_warnings_${case}
      ARGS "case:=${case}"
      TIMEOUT 60
      ${ISOLATED})
  endforeach()
endif()

ament_package()
