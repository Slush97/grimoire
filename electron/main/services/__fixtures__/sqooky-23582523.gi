// Regression excerpt, OptimizationLock change 235825230e0d1a2402fc4ce26ca2de7af5a38c0e.
// Only the nine settings under test. Compare against stock-gameinfo.gi.
GameInfo
{
    RenderSystem
    {
        ExecuteQueuedCommandBuffers "0"
        MinStreamingPoolSizeMB "500"
    }
    ConVars
    {
        thread_pool_option "4"
        cl_fasttempentcollision "1000"
        r_texture_pool_size "256"
        r_texture_stream_max_resolution "128"
        dsd_slow_cpu "1"
        engine_max_ticks_to_simulate "2"
        tv_enable_delta_frames "false"
    }
}
