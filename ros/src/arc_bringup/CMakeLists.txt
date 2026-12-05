cmake_minimum_required(VERSION 3.8)
project(arc_bringup)

find_package(ament_cmake REQUIRED)

install(DIRECTORY launch DESTINATION share/${PROJECT_NAME})

if(BUILD_TESTING)
  find_package(launch_testing_ament_cmake REQUIRED)
  # Each launch test on a ROS domain of its own (ament_cmake_ros): colcon tests
  # packages in parallel, and another package's recorder or player on the same
  # domain subscribes to and publishes on this test's topics
  find_package(ament_cmake_ros REQUIRED)
  set(ISOLATED RUNNER ${ament_cmake_ros_DIR}/run_test_isolated.py)
  # one launch test per backend: the platform must come up on each
  foreach(sim gazebo webots gym)
    add_launch_test(test/test_target.py
      TARGET test_target_sim_${sim}
      ARGS "target:=sim" "sim:=${sim}"
      TIMEOUT 60
      ${ISOLATED})
  endforeach()
  foreach(target replay car)
    add_launch_test(test/test_target.py
      TARGET test_target_${target}
      ARGS "target:=${target}"
      TIMEOUT 60
      ${ISOLATED})
  endforeach()
  # a replay's log holds only what the live platform produces, and names its source (#205)
  add_launch_test(test/test_replay_log.py TIMEOUT 90 ${ISOLATED})
endif()

ament_package()
